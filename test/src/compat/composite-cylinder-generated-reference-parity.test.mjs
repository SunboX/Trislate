import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildCurveBoundedAnalyticFixture } from '../helpers/curve-bounded-analytic-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const reverse of [false, true]) {
    for (const permutation of [[0, 1, 2], [2, 0, 1]]) {
        for (const holes of [[], [{ u0: 0.6, u1: 1.2, v0: 1, v1: 2.4 }]]) {
            test(`composite cylinder allocation follows reference wires: ${reverse}, ${permutation}, ${holes.length}`, async () => {
                const reference = await referencePromise
                const bytes = buildCurveBoundedAnalyticFixture({ reverse, permutation, holes })
                for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                    const parameters = { linearUnit }
                    const expected = reference.ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters, {
                        parallelMesh: {
                            /** Preserves reference working vertices through independent input/output worker clones. */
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
}
