import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Makes repeated-knot curves whose weighted and unweighted working poles retain distinguishable zero signs. */
function makeCurve(degree, weighting) {
    const knots = [-2, 0, 0.5, 1.25, 2]
    const multiplicities = [degree + 1, degree, 1, degree, degree + 1]
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const controlPoints = Array.from({ length: knotVector.length - degree - 1 }, (_, index) => [
        index % 4 === 0 ? -0 : (index % 5) - 2.137,
        index % 3 === 0 ? -0 : (index % 7) - 3.173,
        index % 4 === 0 ? -0 : (index % 2 ? -2 : 3)
    ])
    const curve = { type: 'bspline_curve', degree, knots, multiplicities, knotVector, domain: [-2, 2], controlPoints }
    if (weighting === 'uniform') curve.weights = controlPoints.map(() => 2.25)
    if (weighting === 'varying') curve.weights = controlPoints.map((_, index) => 0.61 + (index % 3) * 0.17)
    return curve
}

test('unweighted and homogeneous B-spline working poles follow reference signed-zero arithmetic', async () => {
    const reference = await referenceReady
    let negativeZeros = 0
    for (const degree of [1, 2, 3, 5]) {
        for (const weighting of ['none', 'uniform', 'varying']) {
            const curve = makeCurve(degree, weighting)
            for (const bounds of [curve.domain, [-0.75, 1.125], [-2.3, 2.25]]) {
                const parameters = [bounds[0], bounds[1], -2, -1.2, -0, 0, 0.5, 0.83, 1.25, 1.93, 2, 2.15]
                const geometry = { ...curve, domain: bounds }
                const spatial = reference.TraceBSplineCurveProjection({ curve: geometry, point: [0.19, 0.29, 0.031], precision: 1e-7, parameters })
                const planar = reference.TracePlanarCurveProjection({
                    curve: { ...geometry, controlPoints: geometry.controlPoints.map((point) => point.slice(0, 2)) },
                    point: [0.19, 0.29],
                    lower: bounds[0],
                    upper: bounds[1],
                    sampleParameters: parameters
                })
                assert.equal(spatial.success, true)
                assert.equal(planar.success, true)
                assert.equal(spatial.evaluations.length, parameters.length)
                assert.equal(planar.evaluations.length, parameters.length)
                for (const [index, parameter] of parameters.entries()) {
                    const expected = spatial.evaluations[index]
                    const direct = BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false })
                    const adaptor = BsplineCurve.evaluateAdaptorPoint(curve, parameter, bounds)
                    assert.deepStrictEqual(direct, expected.d0Point)
                    assert.deepStrictEqual(adaptor, expected.adaptorD0Point)
                    assert.deepStrictEqual(adaptor.slice(0, 2), planar.evaluations[index].d0Point)
                    assert.deepStrictEqual(BsplineCurve.evaluateFirstDerivative(curve, parameter), [expected.point, expected.d1])
                    negativeZeros += expected.d0Point.filter((value) => Object.is(value, -0)).length
                }
            }
        }
    }
    assert.ok(negativeZeros > 0)
})
