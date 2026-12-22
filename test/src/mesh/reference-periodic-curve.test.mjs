import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Builds a reference-valid periodic descriptor with degree equal to its pole count. */
function makePeriodicCurve(degree, endpointMultiplicity, weighting) {
    const multiplicities = [endpointMultiplicity, ...Array(degree - endpointMultiplicity).fill(1), endpointMultiplicity]
    const knots = [0]
    for (let index = 1; index < multiplicities.length; index += 1) knots.push(knots.at(-1) + 0.45 + (index % 3) * 0.2)
    const controlPoints = Array.from({ length: degree }, (_, index) => [Math.cos(index * 0.73), Math.sin(index * 0.62), index * 0.13 - 0.2])
    const curve = {
        type: 'bspline_curve',
        degree,
        controlPoints,
        knots,
        multiplicities,
        domain: [knots[0], knots.at(-1)],
        periodic: true,
        knotVector: PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree)
    }
    if (weighting !== 'none') curve.weights = controlPoints.map((_, index) => (weighting === 'equal' ? 2.25 : 1 + (index % 5) * 0.071))
    return curve
}

test('periodic curves preserve their degree, points and second derivatives when the degree equals the pole count', async () => {
    const reference = await referencePromise
    for (const degree of [2, 3, 4, 5, 7, 13, 20]) {
        for (const endpointMultiplicity of [1, 2]) {
            if (degree <= endpointMultiplicity) continue
            for (const weighting of ['none', 'varying', 'equal']) {
                const curve = makePeriodicCurve(degree, endpointMultiplicity, weighting)
                const period = curve.domain[1] - curve.domain[0]
                const parameters = Array.from({ length: 41 }, (_, index) => (index * 0.113 + 0.032) * period - 1.7 * period)
                const result = reference.TraceBSplineCurveProjection({ curve, point: [0.23, -0.12, 0.4], parameters })
                assert.equal(result.success, true, `reference rejected degree ${degree}, multiplicity ${endpointMultiplicity}, ${weighting}`)
                for (const sample of result.evaluations) {
                    const parameter = sample.parameter
                    assert.deepStrictEqual(BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false }), sample.d0Point)
                    assert.deepStrictEqual(BsplineCurve.evaluatePoint(curve, parameter), sample.adaptorD0Point)
                    assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(curve, parameter), sample.adaptorD0Point)
                    assert.deepStrictEqual(BsplineCurve.evaluateDerivatives(curve, parameter, 2, { clampParameter: false }), [
                        sample.adaptorPoint,
                        sample.adaptorD1,
                        sample.adaptorD2
                    ])
                }
            }
        }
    }
})

test('periodic curve values and derivatives follow reference span selection at knots and wrapped seams', async () => {
    const reference = await referencePromise
    for (const degree of [3, 4, 5, 7, 13, 20]) {
        for (const endpointMultiplicity of [1, 2]) {
            if (degree < endpointMultiplicity + 2) continue
            for (const weighting of ['none', 'varying', 'equal']) {
                const curve = makePeriodicCurve(degree, endpointMultiplicity, weighting)
                const period = curve.domain[1] - curve.domain[0]
                const parameters = curve.knots.flatMap((knot) => {
                    const epsilon = Number.EPSILON * Math.max(1, Math.abs(knot))
                    return [knot - epsilon, knot, knot + epsilon, knot - period, knot + period]
                })
                const result = reference.TraceBSplineCurveProjection({ curve, point: [0.23, -0.12, 0.4], parameters })
                assert.equal(result.success, true)
                for (const sample of result.evaluations) {
                    const parameter = sample.parameter
                    assert.deepStrictEqual(BsplineCurve.evaluateFirstDerivative(curve, parameter), [sample.point, sample.d1])
                    assert.deepStrictEqual(BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false }), sample.d0Point)
                    assert.deepStrictEqual(BsplineCurve.evaluatePoint(curve, parameter), sample.adaptorD0Point)
                    assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(curve, parameter), sample.adaptorD0Point)
                    assert.deepStrictEqual(
                        BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
                            clampParameter: false,
                            adaptorBounds: result.extendedBounds
                        }),
                        [sample.adaptorPoint, sample.adaptorD1, sample.adaptorD2]
                    )
                }
            }
        }
    }
})

test('periodic curve adaptors retain reference trim bounds across multiple basis periods', async () => {
    const reference = await referencePromise
    for (const degree of [3, 4, 5, 7, 13, 20]) {
        for (const endpointMultiplicity of [1, 2]) {
            if (degree < endpointMultiplicity + 2) continue
            for (const weighting of ['none', 'varying', 'equal']) {
                const curve = makePeriodicCurve(degree, endpointMultiplicity, weighting)
                const period = curve.domain[1] - curve.domain[0]
                curve.domain = [-period * 0.4, period * 1.3]
                const parameters = [...curve.knots, ...curve.domain].flatMap((knot) => {
                    const epsilon = Number.EPSILON * Math.max(1, Math.abs(knot))
                    return [knot - epsilon, knot, knot + epsilon, knot - period, knot + period]
                })
                const result = reference.TraceBSplineCurveProjection({ curve, point: [0.23, -0.12, 0.4], parameters })
                assert.equal(result.success, true)
                for (const sample of result.evaluations) {
                    const parameter = sample.parameter
                    assert.deepStrictEqual(BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false }), sample.d0Point)
                    assert.deepStrictEqual(BsplineCurve.evaluatePoint(curve, parameter), sample.adaptorD0Point)
                    assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(curve, parameter), sample.adaptorD0Point)
                    assert.deepStrictEqual(
                        BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
                            clampParameter: false,
                            adaptorBounds: result.extendedBounds
                        }),
                        [sample.adaptorPoint, sample.adaptorD1, sample.adaptorD2]
                    )
                }
            }
        }
    }
})
