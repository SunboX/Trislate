import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingTangentialCurve } from '../../../src/mesh/sampler/bspline/rails/working-tangential-curve-evaluation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})

for (const degree of [2, 3, 5]) {
    for (const rational of [false, true]) {
        test(`trim endpoints retain reference one-sided degree ${degree} ${rational ? 'rational' : 'polynomial'} derivatives`, async () => {
            const referenceBuild = await referencePromise
            const knots = [0, 0.43, 1]
            const multiplicities = [degree + 1, degree, degree + 1]
            const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
            const poleCount = knotVector.length - degree - 1
            for (const offset of [-2e-10, 0, 2e-10]) {
                const parameter = 0.43 + offset
                for (const bounds of [
                    [parameter, 0.9],
                    [0.1, parameter]
                ]) {
                    const curve = {
                        type: 'bspline_curve',
                        degree,
                        domain: [0, 1],
                        knots,
                        multiplicities,
                        knotVector,
                        controlPoints: Array.from({ length: poleCount }, (_, index) => [
                            0.13 * index,
                            0.21 * ((index * index) % 7),
                            0.09 * index
                        ]),
                        weights: rational ? Array.from({ length: poleCount }, (_, index) => 1 + (index % 3) * 0.15) : null
                    }
                    // Zero precision retains exactly these adaptor bounds in the oracle.
                    const expected = referenceBuild.TraceBSplineCurveProjection({
                        curve: { ...curve, domain: bounds },
                        point: curve.controlPoints[0],
                        precision: 0,
                        parameters: [parameter]
                    })
                    assert.equal(expected.success, true)
                    const reference = expected.evaluations[0]
                    const actual = BsplineCurve.evaluateDerivatives(curve, parameter, 2, { adaptorBounds: bounds, clampParameter: false })
                    assert.deepEqual(actual, [reference.adaptorPoint, reference.adaptorD1, reference.adaptorD2])
                    const state = WorkingTangentialCurve.buildOrderedEvaluation(
                        curve,
                        { lengthUnitScale: 1 },
                        bounds
                    ).evaluateDerivativeState(parameter)
                    assert.deepEqual(state.tangent, reference.adaptorD1)
                    assert.deepEqual(state.secondDerivative, reference.adaptorD2)
                }
            }
        })
    }
}

for (const rational of [false, true]) {
    test(`periodic ${rational ? 'rational' : 'polynomial'} trims normalize endpoints and preserve second derivatives on each side of the seam`, async () => {
        const referenceBuild = await referencePromise
        const curve = {
            type: 'bspline_curve',
            degree: 2,
            periodic: true,
            domain: [0, 3],
            controlPoints: [
                [11, 0.4, 3],
                [12, 2.3, 4],
                [10, -0.1, 2]
            ],
            knots: [0, 1, 2, 3],
            multiplicities: [1, 1, 1, 1],
            knotVector: [-2, -1, 0, 1, 2, 3, 4, 5],
            ...(rational ? { weights: [1, 0.8, 1.2] } : {})
        }
        for (const bounds of [
            [0.2, 2.3],
            [3.2, 5.3],
            [3, 6]
        ]) {
            const expected = referenceBuild.TraceBSplineCurveProjection({
                curve: { ...curve, domain: bounds },
                point: [11, 1, 3],
                precision: 0,
                parameters: bounds
            })
            assert.equal(expected.success, true)
            const adaptor = WorkingTangentialCurve.buildOrderedEvaluation(curve, { lengthUnitScale: 1 }, bounds)
            for (const reference of expected.evaluations) {
                const actual = BsplineCurve.evaluateDerivatives(curve, reference.parameter, 2, {
                    adaptorBounds: bounds,
                    clampParameter: false
                })
                assert.deepEqual(actual, [reference.adaptorPoint, reference.adaptorD1, reference.adaptorD2])
                const state = adaptor.evaluateDerivativeState(reference.parameter)
                assert.deepEqual([state.point, state.tangent, state.secondDerivative], actual)
            }
        }
    })
}

for (const rational of [false, true]) {
    test(`extended adaptor evaluates natural ${rational ? 'rational' : 'polynomial'} endpoints through its cache`, async () => {
        const referenceBuild = await referencePromise
        for (const degree of [2, 3, 5]) {
            for (const scale of [1, 1 / 25.4, 7]) {
                const knots = [-0.017, -0.006, 0]
                const multiplicities = [degree + 1, degree, degree + 1]
                const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
                const poleCount = knotVector.length - degree - 1
                const curve = {
                    type: 'bspline_curve',
                    degree,
                    domain: [knots[0], knots.at(-1)],
                    knots,
                    multiplicities,
                    knotVector,
                    controlPoints: Array.from({ length: poleCount }, (_, index) => [
                        (0.2 + index * 0.13) * scale,
                        (0.7 + ((index * index) % 7) * 0.21) * scale,
                        (-0.3 + index * 0.09) * scale
                    ]),
                    weights: rational ? Array.from({ length: poleCount }, (_, index) => 0.8 + (index % 3) * 0.15) : null
                }
                const expected = referenceBuild.TraceBSplineCurveProjection({
                    curve,
                    point: [0, 0, 0],
                    precision: 1e-5 * scale,
                    parameters: curve.domain
                })
                assert.equal(expected.success, true)
                assert.ok(expected.extendedBounds[0] < curve.domain[0])
                assert.ok(expected.extendedBounds[1] > curve.domain[1])
                for (const reference of expected.evaluations) {
                    const actual = BsplineCurve.evaluateDerivatives(curve, reference.parameter, 2, {
                        clampParameter: false,
                        adaptorBounds: expected.extendedBounds
                    })
                    assert.deepEqual(actual, [reference.adaptorPoint, reference.adaptorD1, reference.adaptorD2])
                    const first = BsplineCurve.evaluateDerivatives(curve, reference.parameter, 1, {
                        clampParameter: false,
                        adaptorBounds: expected.extendedBounds
                    })
                    assert.deepEqual(first, [reference.adaptorD1Point, reference.adaptorD1Only])
                }
            }
        }
    })
}
