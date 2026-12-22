import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { projectPlanarCurvePoint } from './curve-point.mjs'
import { BERNSTEIN_TABLES } from '../../numeric/bernstein-tables.mjs'

const {
    points: GAUSS_POINTS,
    weights: GAUSS_WEIGHTS,
    mass: MASS_MATRIX,
    inverse: INVERSE_TANGENCY_MATRIX,
    bernstein: BERNSTEIN_VALUES
} = BERNSTEIN_TABLES[8]

/**
 * Retains the accepted single-span fit for a projected conic.
 * The continuous least-squares fit uses degree eight, seventeen Gauss samples and endpoint
 * tangency constraints. Approximation happens in 3D before poles are mapped to UV.
 * @param {object} curve Transferred circle or ellipse.
 * @param {object} plane Transferred plane.
 * @param {number[]} bounds Increasing retained adaptor interval.
 * @returns {object|null} Polynomial pcurve, or null if interval cutting is required.
 */
export function approximatePlanarConic(curve, plane, bounds) {
    if (!['circle', 'ellipse'].includes(curve.type) || !bounds?.every(Number.isFinite) || !(bounds[1] > bounds[0])) {
        return null
    }
    const [first, last] = bounds
    const span = last - first
    const halfSpan = 0.5 * span
    const middle = 0.5 * (last + first)
    const samples = []
    const weights = []
    for (let index = 0; index < 17; index += 1) {
        const target = index < 9 ? 16 - index : index - 9
        samples[target] = projectPoint(plane, CurveGeometry.evaluatePoint(curve, middle + halfSpan * GAUSS_POINTS[index]))
        weights[target] = 0.5 * GAUSS_WEIGHTS[index]
    }
    const right = Array.from({ length: 9 }, () => [0, 0, 0])
    for (let pole = 0; pole < 9; pole += 1) {
        for (let index = 0; index < 17; index += 1) {
            const coefficient = weights[index] * BERNSTEIN_VALUES[pole][index]
            for (let axis = 0; axis < 3; axis += 1) {
                right[pole][axis] += samples[index][axis] * coefficient
            }
        }
    }
    const poles = Array.from({ length: 9 }, () => [0, 0, 0])
    poles[0] = projectPoint(plane, CurveGeometry.evaluatePoint(curve, first))
    poles[8] = projectPoint(plane, CurveGeometry.evaluatePoint(curve, last))
    const firstTangent = projectVector(plane, CurveGeometry.evaluateTangent(curve, first))
    const lastTangent = projectVector(plane, CurveGeometry.evaluateTangent(curve, last))
    poles[1] = poles[0].map((value, axis) => value + firstTangent[axis] * (span / 8))
    poles[7] = poles[8].map((value, axis) => value - lastTangent[axis] * (span / 8))
    for (let row = 0; row < 9; row += 1) {
        for (let axis = 0; axis < 3; axis += 1) {
            right[row][axis] -= poles[0][axis] * MASS_MATRIX[row][0] + poles[1][axis] * MASS_MATRIX[row][1]
            right[row][axis] -= poles[8][axis] * MASS_MATRIX[row][8] + poles[7][axis] * MASS_MATRIX[row][7]
        }
    }
    const reduced = Array.from({ length: 5 }, () => [0, 0, 0])
    for (let row = 2; row < 7; row += 1) {
        for (let column = 0; column < 9; column += 1) {
            for (let axis = 0; axis < 3; axis += 1) {
                reduced[row - 2][axis] += right[column][axis] * MASS_MATRIX[row][column]
            }
        }
    }
    for (let row = 2; row < 7; row += 1) {
        for (let column = 2; column < 7; column += 1) {
            const coefficient = INVERSE_TANGENCY_MATRIX[row - 2][column - 2]
            for (let axis = 0; axis < 3; axis += 1) {
                poles[row][axis] += coefficient * reduced[column - 2][axis]
            }
        }
    }
    // Accept this interval using the continuous least-squares fit's Gauss-lattice
    // residual. Preserve subtraction order rather than evaluating a new curve.
    const residuals = samples.map((point) => point.slice())
    for (let pole = 0; pole < 9; pole += 1) {
        for (let index = 0; index < 17; index += 1) {
            for (let axis = 0; axis < 3; axis += 1) {
                residuals[index][axis] -= poles[pole][axis] * BERNSTEIN_VALUES[pole][index]
            }
        }
    }
    if (Math.sqrt(Math.max(...residuals.map((point) => Vector3.dot(point, point)))) > 1e-6) {
        return null
    }
    const pcurve = {
        type: 'bspline_curve',
        degree: 8,
        controlPoints: poles.map((point) => [...projectPlanarCurvePoint(plane, point), 0]),
        knotVector: [...Array(9).fill(first), ...Array(9).fill(last)],
        domain: bounds.slice(),
        weights: null,
        periodic: false
    }
    return {
        ...pcurve,
        /**
         * Applies the adaptor's boundary point evaluation and interior polynomial cache.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv(parameter) {
            return (
                parameter === first || parameter === last
                    ? BsplineCurve.evaluateParametricPosition(pcurve, parameter)
                    : BsplineCurve.evaluatePoint(pcurve, parameter)
            ).slice(0, 2)
        }
    }
}

/**
 * Projects a point by computing a dot product, dividing and adding the offset in that order.
 * @param {object} plane Input plane supplying `zAxis`, `origin`.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @returns {number[]} Value produced by the current point.
 */
function projectPoint(plane, point) {
    const factor =
        Vector3.dot(
            plane.origin.map((value, axis) => value - point[axis]),
            plane.zAxis
        ) / Vector3.dot(plane.zAxis, plane.zAxis)
    return point.map((value, axis) => value + factor * plane.zAxis[axis])
}

/**
 * Projects a derivative by computing a dot product, dividing and subtracting the offset in that order.
 * @param {object} plane Input plane supplying `zAxis`.
 * @param {number[]} vector Direction or displacement components used by the computation.
 * @returns {number[]} Value produced by the current vector.
 */
function projectVector(plane, vector) {
    const factor = Vector3.dot(vector, plane.zAxis) / Vector3.dot(plane.zAxis, plane.zAxis)
    return vector.map((value, axis) => value - factor * plane.zAxis[axis])
}
