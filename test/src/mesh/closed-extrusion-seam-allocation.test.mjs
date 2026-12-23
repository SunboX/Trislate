import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('closed extrusion rails allocate both reference seam pcurves before the next edge', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const circle of [false, true]) {
        for (const faceSameSense of [false, true]) {
            for (const height of [0.03, 0.7]) {
                const bytes = buildPeriodicNotchedExtrusionFixture({ circle, faceSameSense, height, closedCompanion: true })
                for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                    const parameters = { linearUnit }
                    const expected = reference.ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    const context = { circle, faceSameSense, height, linearUnit, comparison }
                    assert.equal(comparison.equal, true, JSON.stringify(context))
                    for (const mesh of comparison.meshes) {
                        assert.equal(mesh.triangleOrder.equal, true, JSON.stringify(context))
                        assert.equal(mesh.attributes.position.float32DifferentScalars, 0, JSON.stringify(context))
                    }
                }
            }
        }
    }
})

test('closed ellipse extrusion retains working XYZ through cloned mesh jobs', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    const bytes = buildPeriodicNotchedExtrusionFixture({ height: 0.03, closedCompanion: true })
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        const parameters = { linearUnit }
        const expected = reference.ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Exercises the same structured-clone boundaries as browser mesh workers. */
                async runMeshJobs(jobs, run) {
                    return Promise.all(jobs.map(async (job) => structuredClone(await run(structuredClone(job)))))
                }
            }
        })
        const comparison = compareReferenceResults(actual, expected, { strictRender: true })
        assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
    }
})
