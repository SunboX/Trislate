import { PlacedTopologyBounds } from '../../../src/mesh/bounds/placed-topology.mjs'
import { SphericalFaceBounds } from '../../../src/mesh/sampler/geometry/bounds/spherical-face-bounds.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { ReadStepFile } from '../../../src/index.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const distPromise = require(REFERENCE_MODULE)({ print() {}, printErr() {} })
const modulePath = REFERENCE_DIAGNOSTIC_MODULE
const referencePromise = require(modulePath)({ locateFile: (file) => path.join(path.dirname(modulePath), file), print() {}, printErr() {} })

for (const variant of [
    { radius: 3.7 },
    { radius: 5.1, splitArc: true, permutation: [1, 2, 0], sameSense: false },
    { radius: 1.9, splitArc: true, axis: [-0.4, 0.8, -0.3], permutation: [2, 0, 1], translation: [-11.7, 4.3, 9.1] }
]) {
    test(`spherical stored pcurve hull drives support bounds ${JSON.stringify(variant)}`, async () => {
        const bytes = buildCircularSphericalTrimFixture(variant)
        let unplaced
        await ReadStepFile(buildCircularSphericalTrimFixture({ ...variant, permutation: [0, 1, 2], translation: [0, 0, 0] }), null, {
            parallelMesh: {
                /** Captures the local support before a separate occurrence placement. */
                async runMeshJobs(jobs) {
                    unplaced = { faces: jobs[0].faces }
                    return jobs.map((entry) => ({ ...entry, mesh: null }))
                }
            }
        })
        const permutation = variant.permutation ?? [0, 1, 2]
        const translation = variant.translation ?? [13.1, -7.3, 5.9]
        const matrix = permutation.map((coordinate, axis) =>
            [0, 1, 2].map((index) => Number(index === coordinate)).concat(translation[axis])
        )
        const placed = PlacedTopologyBounds.resolvePlacedTopologyBounds(unplaced, matrix)
        for (const parameters of [null, { linearUnit: 'inch' }]) {
            let job
            await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /** Captures the public job before its mesh is built. */
                    async runMeshJobs(jobs) {
                        job = jobs[0]
                        return jobs.map((entry) => ({ ...entry, mesh: null }))
                    }
                }
            })
            const face = job.faces[0]
            const reference = (await referencePromise).ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [face.id],
                outputFaceIds: [1],
                recordOriginalMeshingPass: true,
                recordOutputFaces: true,
                traceOnly: true,
                traceFullShape: true,
                recordControlIterationTriangulations: false,
                recordControlIterationReplay: false,
                recordControlNodeDecisions: false,
                recordSurfaceNodeReplay: false,
                recordFrontierNodeReplay: false
            })
            const expected = (await distPromise).ReadStepFile(bytes, parameters)
            assert.equal(reference.success, true)
            assert.equal(expected.success, true)
            const output = reference.trace.outputFaces[0]
            assert.deepEqual(
                output.points.flat(),
                expected.meshes[0].attributes.position.array,
                'original referenceBuild positions must equal dist'
            )
            assert.deepEqual(output.triangles.flat(), expected.meshes[0].index.array, 'original referenceBuild triangles must equal dist')
            const box = MeshingBounds.resolveFaceBox(face)
            assert.ok(box, 'a generated spherical pcurve wire must provide its restricted support box')
            if (variant.sameSense !== false) {
                const range = SphericalFaceBounds.resolveFacePcurveRange(face, AnalyticGeometry.describeSurface(face.surface.entity))
                const poles = reference.trace.edges.flatMap((edge) => edge.pcurvePoles)
                for (const [axis, direction] of [
                    [0, 'u'],
                    [1, 'v']
                ]) {
                    assert.ok(Math.abs(range[`${direction}Min`] - Math.min(...poles.map((pole) => pole[axis]))) < 2e-12)
                    assert.ok(Math.abs(range[`${direction}Max`] - Math.max(...poles.map((pole) => pole[axis]))) < 2e-12)
                }
            }
            const settings = reference.trace.meshingSettings
            const scale = parameters?.linearUnit === 'inch' ? 25.4 : 1
            for (const end of ['min', 'max']) {
                const expectedEnd = settings[end === 'min' ? 'boundingBoxMin' : 'boundingBoxMax']
                for (let axis = 0; axis < 3; axis += 1) {
                    const raw = expectedEnd[axis] + (end === 'min' ? settings.boundingBoxGap : -settings.boundingBoxGap)
                    assert.ok(Math.abs(box[end][axis] / scale - raw) < 2e-11, JSON.stringify({ end, axis, box, raw, scale }))
                    assert.ok(Math.abs(placed[end][axis] / scale - raw) < 2e-11, JSON.stringify({ end, axis, placed, raw, scale }))
                }
            }
            const actualAverage = job.options.meshingSettings.averageBoundingBoxSize / scale
            assert.ok(
                Math.abs(actualAverage - settings.averageBoundingBoxSize) < 2e-11,
                JSON.stringify({ actualAverage, expectedAverage: settings.averageBoundingBoxSize })
            )
        }
    })
}
