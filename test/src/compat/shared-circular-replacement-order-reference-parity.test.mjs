import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const coneSameSense of [false, true]) {
    for (const rotated of [false, true]) {
        test(`reversed shared circular replacements retain reference stored order: ${coneSameSense}, ${rotated}`, async () => {
            const reference = await referencePromise
            const bytes = buildSeparateCircularCylinderFixture({
                coneContinuation: true, coneSharedEdgeSense: false, coneSameSense, rotated
            })
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                const parameters = { linearUnit }
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters, {
                    parallelMesh: {
                        /** Checks replacement storage across both worker serialization boundaries. */
                        async runMeshJobs(jobs, run) {
                            return Promise.all(jobs.map(async (job) => structuredClone(await run(structuredClone(job)))))
                        }
                    }
                })
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
            }
        })
    }
}
