import { ReplayPolygonPredicates } from '../../../src/mesh/sampler/bspline/polygons/simple-polygon-predicates.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('polygon pivot angles retain reference vector arithmetic in every quadrant', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print() {},
        printErr() {}
    })
    for (const first of [
        [1, 0],
        [0.7, 0.3],
        [-1, 2],
        [1e-4, -7e-3]
    ]) {
        for (let index = 0; index < 257; index += 1) {
            const second = [Math.sin(index * 0.02413), Math.cos(index * 0.019273)]
            const expected = reference.TracePlanarVectorAngle({ first, second })
            assert.equal(expected.success, true)
            assert.equal(ReplayPolygonPredicates.vectorAngle(first, second), expected.angle, JSON.stringify({ first, second }))
        }
    }
    assert.equal(reference.TracePlanarVectorAngle({ first: [0, 0], second: [1, 0] }).success, false)
    assert.equal(reference.TracePlanarVectorAngle({ first: [NaN, 0], second: [1, 0] }).success, false)
})
