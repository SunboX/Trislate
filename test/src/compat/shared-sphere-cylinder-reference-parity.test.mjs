import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const geometry of [
    { radius: 2.7 },
    { radius: 4.1, splitArc: true },
    { radius: 2.7, firstAngle: 0.17 },
    { radius: 4.1, firstAngle: 0.17, splitArc: true },
    { radius: 1.3, firstAngle: -0.41, splitArc: true },
    { radius: 1.3, firstAngle: -0.41, splitArc: true, placement: { permutation: [1, 2, 0], translation: [-31.2, 4.7, 17.6] } },
    { radius: 1.3, firstAngle: -0.41, splitArc: true, placement: { permutation: [2, 0, 1], translation: [0.125, -0.375, 0.625] } }
]) {
    for (const parameters of [null, { angularDeflection: 0.37 }, { linearUnit: 'inch' }, { linearUnit: 'foot' }]) {
        test(`shared spherical and cylindrical faces match the reference: ${JSON.stringify({ geometry, parameters })}`, async () => {
            const bytes = buildSharedSphereCylinderFixture(geometry)
            const actual = await ReadStepFile(bytes, parameters)
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.deepStrictEqual(actual, expected)
        })
    }
}

test('shared spherical seam vertices survive cloned mesh jobs', async () => {
    const bytes = buildSharedSphereCylinderFixture({ radius: 1.3, firstAngle: -0.41, splitArc: true })
    for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }]) {
        const actual = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Exercises the structured-clone boundary used by independent mesh workers. */
                async runMeshJobs(jobs, runJob) {
                    return await Promise.all(jobs.map((job) => runJob(structuredClone(job))))
                }
            }
        })
        assert.deepStrictEqual(actual, reference.ReadStepFile(bytes, parameters))
    }
})
