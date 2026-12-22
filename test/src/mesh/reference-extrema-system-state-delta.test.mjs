import { solveTwoByTwoGauss } from '../../../src/brep/surfaces/bspline/extrema/extrema-gauss-solver.mjs'
import { evaluateBsplineSurfaceAdaptorDerivativeState } from '../../../src/brep/surfaces/bspline/adaptors/surface-adaptor-state.mjs'
import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { captureExtremaSystem } from '../helpers/extrema-system.mjs'

/**
 * Creates a synthetic tensor surface with unequal knot spans.
 * @param {number} uDegree Degree along U.
 * @param {number} vDegree Degree along V.
 * @param {boolean} rational Whether the surface carries non-uniform weights.
 * @param {boolean} collapsed Whether every pole of one U row is the same point, so the V tangent vanishes.
 * @returns {object} B-spline surface descriptor accepted by the extrema evaluators.
 */
function createSurface(uDegree, vDegree, rational, collapsed) {
    const uCount = uDegree + 3
    const vCount = vDegree + 3
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uKnotVector: [...new Array(uDegree + 1).fill(-0.7), -0.13, 0.42, ...new Array(uDegree + 1).fill(1.3)],
        vKnotVector: [...new Array(vDegree + 1).fill(-0.3), 0.27, 0.81, ...new Array(vDegree + 1).fill(1.7)],
        uDomain: [-0.7, 1.3],
        vDomain: [-0.3, 1.7],
        uPeriodic: false,
        vPeriodic: false,
        controlPoints: Array.from({ length: uCount }, (_, u) =>
            Array.from({ length: vCount }, (_, v) =>
                collapsed ? [u * 0.73, Math.cos(u * 0.4), Math.sin(u * 0.9)] : [u * 0.73, v * 1.13, Math.sin(u * 0.9 + v * 0.7)]
            )
        ),
        weights: rational ? Array.from({ length: uCount }, (_, u) => Array.from({ length: vCount }, (_, v) => 0.7 + (u + v) * 0.13)) : null
    }
}

/**
 * Asserts that two number arrays agree bit for bit, including signed zeros and NaN.
 * @param {number[]} actual Values under test.
 * @param {number[]} expected Reference values.
 * @param {string} label Case description for the failure message.
 * @returns {void}
 */
function assertSameNumbers(actual, expected, label) {
    assert.ok(Array.isArray(actual), `${label}: not an array`)
    assert.equal(actual.length, expected.length, label)
    for (let index = 0; index < expected.length; index += 1) {
        assert.ok(Object.is(actual[index], expected[index]), `${label} component ${index}: ${actual[index]} vs ${expected[index]}`)
    }
}

/**
 * Checks the live projection evaluator against the surface orthogonality residual and Jacobian formulas.
 * @param {object} surface B-spline surface descriptor.
 * @param {number[]} point Fixed 3D point.
 * @param {number[]} uv Surface parameters of the evaluation.
 * @param {string} label Case description for the failure messages.
 * @returns {{ singular: boolean }} Whether the reference solver rejected the Jacobian.
 */
function assertSystemState(surface, point, uv, label) {
    const system = captureExtremaSystem(surface, point)(uv)

    // F = (S - P). Su, (S - P). Sv and its symmetric Jacobian, in the operand order of the evaluator.
    const state =
        evaluateBsplineSurfaceAdaptorDerivativeState(surface, uv, 2) ??
        BsplineSurface.evaluateDerivativeState(surface, uv, 2, { clampUv: false })
    const offset = Vector3.subtract(state.point, point)
    const a12 = Vector3.dot(state.tangentV, state.tangentU) + Vector3.dot(offset, state.crossDerivative)
    assertSameNumbers(system.residual, [Vector3.dot(offset, state.tangentU), Vector3.dot(offset, state.tangentV)], `${label} residual`)
    assert.equal(system.jacobian.length, 2, label)
    assertSameNumbers(
        system.jacobian[0],
        [Vector3.dot(state.tangentU, state.tangentU) + Vector3.dot(offset, state.secondU), a12],
        `${label} jacobian row 0`
    )
    assertSameNumbers(
        system.jacobian[1],
        [a12, Vector3.dot(state.tangentV, state.tangentV) + Vector3.dot(offset, state.secondV)],
        `${label} jacobian row 1`
    )

    // The solver computes J * delta = -F, so the evaluator supplies only residuals and derivatives.
    assert.equal(system.delta, null, label)
    return { singular: solveTwoByTwoGauss(system.jacobian, [-system.residual[0], -system.residual[1]]) === null }
}

test('the projection evaluates the reference extrema system on regular patches', () => {
    let regular = 0
    for (const [uDegree, vDegree] of [
        [1, 1],
        [2, 3],
        [3, 3]
    ]) {
        for (const rational of [false, true]) {
            const surface = createSurface(uDegree, vDegree, rational, false)
            for (const point of [
                [0.4, 1.9, 0.3],
                [2.1, -0.6, 1.7]
            ]) {
                for (const uv of [
                    [-0.7, -0.3],
                    [-0.13, 0.27],
                    [0.1, 0.5],
                    [0.77, 1.21],
                    [1.3, 1.7]
                ]) {
                    const label = `degree ${uDegree}/${vDegree}, rational ${rational}, point ${point}, UV ${uv}`
                    if (!assertSystemState(surface, point, uv, label).singular) {
                        regular += 1
                    }
                }
            }
        }
    }
    // The lattice must exercise real solves, not only rejected pivots.
    assert.ok(regular >= 30, `only ${regular} regular systems`)
})

test('the projection evaluates a singular Jacobian on a patch without V extent', () => {
    for (const [uDegree, vDegree] of [
        [2, 2],
        [3, 1]
    ]) {
        // All poles of a U row coincide on a polynomial surface, so Sv, Suv and Svv vanish and Gaussian elimination
        // rejects the second pivot. Varying weights would move the point along V, hence no rational variant.
        const surface = createSurface(uDegree, vDegree, false, true)
        for (const uv of [
            [0.1, 0.5],
            [0.77, 1.21]
        ]) {
            const label = `collapsed, degree ${uDegree}/${vDegree}, UV ${uv}`
            const point = [0.4, 1.9, 0.3]
            assert.equal(assertSystemState(surface, point, uv, label).singular, true, label)
        }
    }
})
