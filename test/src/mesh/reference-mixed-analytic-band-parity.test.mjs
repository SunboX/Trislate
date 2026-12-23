import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const geometries = [
    { splineLowerRail: true },
    { splineUpperRail: true },
    { splineLowerRail: true, splitRail: true, angle: 1.7 },
    { splineUpperRail: true, rotated: true, scale: 2.3 },
    { splineLowerRail: true, lineMeridians: false, angle: 2.2 },
    { splineUpperRail: true, splineRailExtension: 0.02, angle: 0.8 }
]
const budgets = [null, { linearUnit: 'inch' }, { linearDeflectionType: 'absolute_value', linearDeflection: 0.017, angularDeflection: 0.37 }]

for (const type of ['cone', 'cylinder']) {
    for (const geometry of geometries) {
        for (const params of budgets) {
            test(`mixed-rail ${type} raw mesh matches reference ${JSON.stringify({ geometry, params })}`, async () => {
                const source = buildLineRevolutionTrimFixture({
                    lineMeridians: true,
                    ...(type === 'cone' ? { directCone: true } : { directCylinder: true, taper: 0 }),
                    ...geometry
                })
                const bytes = new TextEncoder().encode(source)
                const actual = await ReadStepFile(bytes, params)
                const expected = (await referencePromise).ReadStepFile(bytes, params)
                assert.equal(actual.success, true)
                assert.equal(expected.success, true)
                assert.equal(actual.meshes.length, 1)
                assert.equal(expected.meshes.length, 1)
                for (const field of ['position', 'normal']) {
                    assert.deepEqual(
                        Array.from(actual.meshes[0].attributes[field].array),
                        Array.from(expected.meshes[0].attributes[field].array)
                    )
                }
                assert.deepEqual(Array.from(actual.meshes[0].index.array), Array.from(expected.meshes[0].index.array))
            })
        }
    }
}
