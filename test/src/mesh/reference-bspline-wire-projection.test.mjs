import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('warped and closed spline supports retain the reference projected and supplied trims after job transport', async () => {
    const reference = await createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))()
    const cases = [
        buildMultiwireBsplineFixture({
            height: 0.8,
            reversed: true,
            rotate: true,
            reverseCurves: true,
            translation: [11.2, 8.4, 3.3],
            vInteriorKnot: 0.42,
            holes: []
        }),
        buildPeriodicBsplineStoredPcurvesFixture({ uvSwapped: true, reverseFace: true, reversed: true })
    ]
    for (const bytes of cases) {
        const settings = { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.59 }
        const expected = reference.ReadStepFile(bytes, settings)
        assert.equal(expected.success, true)
        assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
        assert.deepStrictEqual(await ReadStepFile(bytes, settings), expected)
        const actual = await ReadStepFile(bytes, settings, {
            parallelMesh: {
                /** Runs every cloned occurrence graph in reverse scheduling order. */
                async runMeshJobs(jobs, run) {
                    return Promise.all(jobs.toReversed().map(async (job) => structuredClone(await run(structuredClone(job)))))
                }
            }
        })
        assert.deepStrictEqual(actual, expected)
    }
})
