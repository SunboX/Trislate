import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('an empty reference curve-extrema search stays empty instead of accepting a clamped iterate', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const degree of [2, 3]) {
        for (const scale of [0.001, 1, 50]) {
            const curve = {
                type: 'bspline_curve',
                degree,
                controlPoints: Array.from({ length: degree + 1 }, (_, index) => [
                    (index * scale) / degree,
                    (index * index * scale) / (degree * degree),
                    (index * scale) / (2 * degree)
                ]),
                domain: [0, 1],
                knots: [0, 1],
                multiplicities: [degree + 1, degree + 1],
                knotVector: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)]
            }
            const point = [-0.3 * scale, -0.2 * scale, -0.1 * scale]
            const precision = 1e-7
            const expected = reference.TraceBSplineCurveProjection({ curve, point, precision })
            assert.equal(expected.success, true)
            assert.deepEqual(expected.extrema, [])
            const actual = BsplineCurveProjection.solveCurveProjectionRoot(
                curve,
                point,
                0.5,
                expected.extendedBounds,
                precision,
                false,
                0,
                expected.extendedBounds
            )
            assert.equal(actual, null, JSON.stringify({ degree, scale, actual }))
        }
    }
})
