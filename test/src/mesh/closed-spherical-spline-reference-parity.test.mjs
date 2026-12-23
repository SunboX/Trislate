import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildClosedSphericalSplineFixture } from '../helpers/closed-spherical-spline-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()
const diagnosticPath = REFERENCE_DIAGNOSTIC_MODULE

for (const variation of [
    { latitude: 0.27 },
    { latitude: 0.81 },
    { latitude: -0.43, radius: 1.3, sameSense: false, permutation: [2, 0, 1], translation: [-2.1, 5.3, -7.9] },
    { latitude: 0.57, radius: 1.3, sameSense: false, permutation: [2, 0, 1], translation: [-2.1, 5.3, -7.9] }
]) {
    const { latitude } = variation
    test(`closed spherical spline preserves reference pole, seam cuts and strict rendering at latitude ${latitude}`, async () => {
        const reference = await referencePromise
        for (const phase of [0, 0.37]) {
            const bytes = buildClosedSphericalSplineFixture({ ...variation, phase })
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                const parameters = { linearUnit }
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify({ latitude, phase, linearUnit, comparison }))
            }
        }
    })
}

test('spherical split intervals retain the reference edge validation tolerance before face control', {
    skip: !existsSync(diagnosticPath)
}, async () => {
    const reference = await createRequire(import.meta.url)(diagnosticPath)({ print() {}, printErr() {} })
    const bytes = buildClosedSphericalSplineFixture({ phase: 0.37, latitude: 0.27 })
    const expected = reference.ReadStepFileWithTrace(bytes, null, {
        faceIds: [12],
        traceOnly: true,
        traceFullShape: true,
        recordOriginalMeshingPass: true,
        recordControlIterationTriangulations: false,
        recordControlIterationReplay: false,
        recordControlNodeDecisions: false,
        recordSurfaceNodeReplay: false,
        recordFrontierNodeReplay: false
    })
    assert.equal(expected.success, true)
    let actualTolerance = null
    await ReadStepFile(bytes, null, {
        parallelMesh: {
            /** Observes prepared tolerance maps before running any face mesher. */
            async runMeshJobs(jobs) {
                const settings = jobs[0].options.meshingSettings
                actualTolerance = settings.faceShapeToleranceById.get(12) * settings.lengthUnitScale
                return jobs.map((job) => ({ ...job, mesh: null }))
            }
        }
    })
    assert.equal(actualTolerance, expected.trace.faces.find((face) => face.faceId === 12).maxShapeTolerance)
})
