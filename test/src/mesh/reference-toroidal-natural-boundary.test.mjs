import { TorusFacePcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { resolveToroidalNaturalBoundary } from '../../../src/mesh/sampler/torus/trimmed-faces/natural-boundary.mjs'
import { buildToroidalNaturalWire } from '../../../src/mesh/sampler/torus/trimmed-faces/natural-wire.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const modulePath = REFERENCE_DIAGNOSTIC_MODULE
const referencePromise = createRequire(import.meta.url)(modulePath)({
    locateFile: (file) => path.join(path.dirname(modulePath), file),
    print() {},
    printErr() {}
})
const publicReference = createRequire(import.meta.url)(REFERENCE_MODULE)()

test('an unshifted natural torus rectangle retains the original face construction vertex', () => {
    const surface = {
        type: 'torus',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        majorRadius: 4,
        minorRadius: 1
    }
    const settings = { linearDeflection: 0.05, angularDeflection: 0.5, minimumCurveLength: 0.005, lengthUnitScale: 1 }
    const hole = {
        frontierLoop: [],
        constraintEdges: [],
        boundaryConstraintEdges: [],
        classifierBoundaryUvs: [],
        edgePolygons: [],
        edgeParameters: []
    }
    for (const shift of [0, 2e-10]) {
        const range = [shift, shift + Math.PI * 2]
        const wire = buildToroidalNaturalWire(surface, settings, { bounds: [range, range] }, hole)
        for (const polygon of wire.edgePolygons) {
            assert.deepStrictEqual(wire.frontierLoop[polygon[0]].position, [5, 0, 0])
            assert.deepStrictEqual(wire.frontierLoop[polygon.at(-1)].position, [5, 0, 0])
        }
    }
})

for (const variant of [
    { sameSense: false },
    { major: 6.7, minor: 1.4, u0: 1.2, u1: 2.1, v0: 2.3, v1: 3.4, phase: 0.72, sameSense: false },
    {
        major: 3.8,
        minor: 0.6,
        u0: -0.27,
        u1: 0.93,
        v0: -0.89,
        v1: 0.31,
        phase: 1.23,
        permutation: [1, 2, 0],
        translation: [-3.7, 7.1, 2.9],
        sameSense: false
    }
]) {
    test(`natural torus cuts and support bounds follow reference healing ${JSON.stringify(variant)}`, async () => {
        const bytes = buildToroidalRectangleFixture(variant)
        let job
        await ReadStepFile(bytes, null, {
            parallelMesh: {
                /** Captures the actual support and meshing budget before tessellation. */
                async runMeshJobs(jobs) {
                    job = jobs[0]
                    return jobs.map((entry) => ({ ...entry, mesh: null }))
                }
            }
        })
        const face = job.faces[0]
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const selection = resolveToroidalNaturalBoundary(face, TorusFacePcurveContext.buildFacePcurveContext(face, surface))
        assert.ok(selection)
        const reference = (await referencePromise).ReadStepFileWithTrace(bytes, null, {
            faceIds: [face.id],
            recordOriginalMeshingPass: true,
            traceOnly: true,
            recordControlIterationTriangulations: false,
            recordControlIterationReplay: false,
            recordControlNodeDecisions: false,
            recordSurfaceNodeReplay: false,
            recordFrontierNodeReplay: false
        })
        assert.equal(reference.success, true)
        const range = reference.trace.faces[0]
        for (let axis = 0; axis < 2; axis++) {
            assert.ok(Math.abs(selection.bounds[axis][0] - range.classifierRangeMin[axis]) < 2e-12)
            assert.ok(Math.abs(selection.bounds[axis][1] - range.classifierRangeMax[axis]) < 2e-12)
        }
        const box = MeshingBounds.resolveFaceBox(face)
        const settings = reference.trace.meshingSettings
        for (const end of ['min', 'max']) {
            const expected = settings[end === 'min' ? 'boundingBoxMin' : 'boundingBoxMax']
            for (let axis = 0; axis < 3; axis++) {
                const raw = expected[axis] + (end === 'min' ? settings.boundingBoxGap : -settings.boundingBoxGap)
                assert.ok(Math.abs(box[end][axis] - raw) < 2e-11, JSON.stringify({ box, raw, axis, end }))
            }
        }
        assert.ok(Math.abs(job.options.meshingSettings.averageBoundingBoxSize - settings.averageBoundingBoxSize) < 2e-11)
    })
    test(`shifted torus seams retain the reference shared corner and working-unit edge nodes ${JSON.stringify(variant)}`, async () => {
        const bytes = buildToroidalRectangleFixture(variant)
        const referenceBuild = await publicReference
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            const parameters = { linearUnit }
            const expected = referenceBuild.ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
        }
    })
}
