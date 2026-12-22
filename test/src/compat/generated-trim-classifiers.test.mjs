import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import { EdgeSamplingSettings } from '../../../src/mesh/sampler/sampling/edge-settings.mjs'
import { findClosestBsplineParameter } from '../../../src/mesh/sampler/bspline/segment-sampling.mjs'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { exportTriangulationNormals } from '../helpers/triangulation-normals.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'

const diagnostics = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })

/**
 * Records the actual job settings before sampling and traces the same face and edges independently.
 * @param {Uint8Array} bytes Single-face STEP input.
 * @param {{linearDeflectionType:string,linearDeflection:number,angularDeflection:number}|null} [parameters=null] Deflection controls.
 * @returns {Promise<{face:object,settings:object,surface:object,trace:object}>} Topology, deflection, surface and classifier records.
 */
async function traceSingleFace(bytes, parameters = null) {
    let scope
    const { expected } = await compareGeneratedSurface(bytes, parameters, {
        parallelMesh: {
            runMeshJobs: async (jobs, runJob) => {
                assert.equal(jobs.length, 1)
                const [job] = jobs
                assert.equal(job.faces.length, 1)
                scope = { face: job.faces[0], settings: job.options.meshingSettings }
                return [await runJob(structuredClone(job))]
            }
        }
    })
    const { face, settings } = scope
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const edgeIds = face.bounds.flatMap((bound) => bound.edges.map((edge) => edge.id))
    const result = (await diagnostics).ReadStepFileWithTrace(bytes, parameters, {
        outputFaceIds: [1], edgeIds, recordOutputFaces: true, traceFullShape: true, traceOnly: true
    })
    assert.equal(result.success, true)
    const { trace } = result
    assert.deepEqual(trace.outputFaces.map((output) => output.sourceFaceId), [face.id])
    assert.ok(Math.abs(settings.linearDeflection - trace.meshingSettings.linearDeflection) < 2e-15)
    const sample = SurfaceSampler.sample(face, settings)
    const normals = exportTriangulationNormals(sample.positions, sample.indices, face.sameSense)
    assertReferenceRenderedFace({ ...sample, normals }, extractPublicFace(expected.meshes[0], 0), { strictRender: true })
    return { face, settings, surface, trace }
}

for (const rotated of [false, true]) {
    for (const useAbsolute of [false, true]) {
        test(`opposed circular rails retain root deflection and sampled diagonals, rotated ${rotated}, absolute ${useAbsolute}`, async () => {
            const bytes = buildSeparateCircularCylinderFixture({ rotated, firstAngle: 0.41, secondAngle: 2.64 })
            const parameters = useAbsolute ? { linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.5 } : null
            const { surface } = await traceSingleFace(bytes, parameters)
            assert.equal(surface.type, 'cylinder')
        })
    }

    for (const angle of [0.83, 2.12]) {
        test(`projected cylinder rails preserve every retained spline parameter, angle ${angle}, rotated ${rotated}`, async () => {
            const source = buildLineRevolutionTrimFixture({ directCylinder: true, taper: 0, rotated, splineRails: true, angle })
            const { face, settings, surface, trace } = await traceSingleFace(new TextEncoder().encode(source))
            assert.equal(surface.type, 'cylinder')
            let compared = 0
            for (const edge of face.bounds[0].edges) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                if (curve.type !== 'bspline_curve') {
                    continue
                }
                const traced = trace.edges.find((item) => item.edgeId === edge.id)
                // Traced edge parameters run in the curve's intrinsic order, including for reversed loop occurrences.
                const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgePoints(edge, surface, settings, { parameterOrder: 'curve' })
                const actual = samples.map((point) => findClosestBsplineParameter(curve, point))
                assert.deepEqual(actual.map((u) => u.toFixed(12)), traced.finalParameters.map((u) => u.toFixed(12)))
                compared++
            }
            assert.ok(compared >= 2)
        })
    }

    for (const height of [0.19, 1.25]) {
        test(`direct spline classifier retains complete UV chains at height ${height}, rotated ${rotated}`, async () => {
            const bytes = buildMultiwireBsplineFixture({ height, rotate: rotated, holes: [] })
            const { face, settings, surface, trace } = await traceSingleFace(bytes)
            assert.equal(surface.type, 'bspline_surface')
            assert.equal(surface.sourceKind, 'direct')
            const { classifierLoop } = BsplineSurfaceWire.sampleWireReplay(
                face.bounds[0], surface, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings), { faceSameSense: face.sameSense !== false }
            )
            const chain = trace.faces[0].classifierWires.at(-1)
            assert.ok(chain.length > 3)
            assert.equal(classifierLoop.length, chain.length)
            for (const [index, point] of classifierLoop.entries()) {
                const [u, v] = chain[index]
                assert.ok(Math.hypot(point.uv[0] - u, point.uv[1] - v) < 1e-8, `UV point ${index}`)
            }
        })
    }
}
