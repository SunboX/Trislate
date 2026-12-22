import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'
const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })
for (const degree of [1, 2, 3, 5, 7])
    for (const rational of [false, true]) {
        test('reference cached curve position and first two derivatives degree=' + degree + ' rational=' + rational, async () => {
            const reference = await referencePromise
            for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
                const knots = [-0.3, 0.2, 0.65, 1.4],
                    multiplicities = [degree + 1, 1, 1, degree + 1]
                const curve = {
                    type: 'bspline_curve',
                    degree,
                    knots,
                    multiplicities,
                    domain: [-0.3, 1.4],
                    knotVector: knots.flatMap((v, i) => Array(multiplicities[i]).fill(v)),
                    controlPoints: Array.from({ length: degree + 3 }, (_, i) =>
                        [0.7 * i - 0.2, Math.sin(i * 0.3), i * i * 0.09].map((v) => v * scale)
                    ),
                    ...(rational ? { weights: Array.from({ length: degree + 3 }, (_, i) => 0.7 + i * 0.13) } : {})
                }
                const parameters = [-0.17, -0, 0.13, 0.4, 0.88, 1.3]
                const expected = reference.TraceBSplineCurveProjection({ curve, point: [0, 0, 0], precision: 1e-7, parameters })
                assert.equal(expected.success, true)
                for (const row of expected.evaluations) {
                    const options = { clampParameter: false, adaptorBounds: curve.domain }
                    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, row.parameter, 0, options), [row.adaptorD0Point])
                    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, row.parameter, 1, options), [
                        row.adaptorD1Point,
                        row.adaptorD1Only
                    ])
                    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, row.parameter, 2, options), [
                        row.adaptorPoint,
                        row.adaptorD1,
                        row.adaptorD2
                    ])
                }
            }
        })
    }
