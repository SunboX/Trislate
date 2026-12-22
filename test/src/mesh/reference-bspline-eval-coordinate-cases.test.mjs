import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Returns the adjacent positive binary64 value without a decimal approximation.
 * @param {number} value Positive finite input.
 * @param {bigint} direction One representable step in either direction.
 * @returns {number} Exact neighboring value.
 */
function neighbor(value, direction) {
    const view = new DataView(new ArrayBuffer(8))
    view.setFloat64(0, value)
    view.setBigUint64(0, view.getBigUint64(0) + direction)
    return view.getFloat64(0)
}

test('reference Cartesian and homogeneous Eval cases preserve direct points and workspace boundaries', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const degree of [1, 2, 3, 5, 7]) {
        for (const weighted of [false, true]) {
            const count = degree + 2
            const curve = {
                type: 'bspline_curve',
                degree,
                domain: [0, 1],
                knots: [0, 0.37, 1],
                multiplicities: [degree + 1, 1, degree + 1],
                knotVector: [...Array(degree + 1).fill(0), 0.37, ...Array(degree + 1).fill(1)],
                controlPoints: Array.from({ length: count }, (_, i) => [0.13 + i * 0.71, -1.7 + i * i * 0.13, i * 0.17 - i * i * 0.03]),
                ...(weighted ? { weights: Array.from({ length: count }, (_, i) => 0.91 + i * 0.13) } : {})
            }
            const snapshot = structuredClone(curve)
            const parameters = [-0.13, -0, 0, 0.13, neighbor(0.37, -1n), 0.37, neighbor(0.37, 1n), 0.71, 1, 1.13]
            const expected = reference.TraceBSplineCurveProjection({ curve, point: curve.controlPoints[0], precision: 1e-7, parameters })
            assert.equal(expected.success, true)
            assert.equal(expected.evaluations.length, parameters.length)
            const dimension = weighted ? 4 : 3
            for (const sample of expected.evaluations) {
                const { evaluatedParameter, controlPointStart, localKnots } = BsplineCurve.prepareEvaluation(curve, sample.parameter, {
                    clampParameter: false
                })
                // This prefix/suffix belongs to the numerical scratch buffer, not
                // to a mesh. Reference Eval must only reduce its selected pole block.
                const workspace = [17.13, -0]
                for (let i = 0; i <= degree; i++) {
                    const index = controlPointStart + i
                    const weight = curve.weights?.[index] ?? 1
                    workspace.push(...curve.controlPoints[index].map((value) => value * weight))
                if (weighted) {
                    workspace.push(weight)
                }
                }
                workspace.push(-23.71)
                BsplineSurfacePolynomial.applyEvaluationAtOffset(evaluatedParameter, degree, localKnots, dimension, workspace, 2)
                const weight = weighted ? workspace[5] : 1
                assert.deepEqual(
                    workspace.slice(2, 5).map((value) => value / weight),
                    sample.d0Point
                )
                const options = { clampParameter: false }
                const direct = BsplineCurve.evaluateParametricPosition(curve, sample.parameter, options)
                const located = BsplineCurve.evaluateParametricPosition(curve, sample.parameter, options, controlPointStart + degree)
                assert.deepEqual(direct, sample.d0Point)
                assert.deepEqual(located, sample.d0Point)
                // Later calls reuse the working poles. No returned point may alias those poles or a prior result.
                direct[0] = NaN
                assert.deepEqual(located, sample.d0Point)
                assert.deepEqual(BsplineCurve.evaluateParametricPosition(curve, sample.parameter, options), sample.d0Point)
                assert.deepEqual(workspace.slice(0, 2), [17.13, -0])
                assert.equal(workspace.at(-1), -23.71)
                assert.deepEqual(curve, snapshot)
            }
        }
    }
})
