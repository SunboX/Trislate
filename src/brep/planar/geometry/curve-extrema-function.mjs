import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'

/**
 * Builds the normalized derivative of the point-to-curve distance function.
 * Singular tangents use higher derivatives, then a three-point direction;
 * the scalar derivative has a separate three-point fallback with a larger step.
 *
 * @param {object} curve Planar curve adaptor with value and derivative callbacks.
 * @param {number[]} target Point whose distance is differentiated.
 * @returns {{value: function, values: function}} Scalar function callbacks.
 */
export function createPlanarCurveExtremaFunction(curve, target) {
    const analytic = ['line', 'circle', 'ellipse', 'hyperbola', 'parabola'].includes(curve.type)
    const tolerance = analytic ? 1e-20 : searchDerivativeTolerance(curve)
    let lastParameter = 0
    const [first, last] = curve.domain
    const span = last >= Number.MAX_VALUE || first <= -Number.MAX_VALUE ? 0 : last - first

    /**
     * Evaluates F, retaining failure when every available tangent is zero.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number|null} Value, or null when unavailable.
     */
    function value(parameter) {
        lastParameter = parameter
        const firstOrderState = curve.type === 'bspline_curve' ? BsplineCurve.evaluateDerivatives(curve, parameter, 1) : null
        const state = firstOrderState ? { point: firstOrderState[0], d1: firstOrderState[1] } : curve.derivatives(parameter)
        let tangent = state.d1
        if (tangent.some((component) => Math.abs(component) >= 1e100)) {
            return null
        }
        let speed = magnitude(tangent)
        if (!analytic && speed <= tolerance) {
            const step = Math.max(span * 1e-3, 1e-7)
            let higher = curve.type === 'bspline_curve'
                ? BsplineCurve.evaluateLocalDerivatives(curve, parameter, 2, { clampParameter: false })?.[2] ?? [0, 0]
                : state.d2
            if (magnitude(higher) <= tolerance) {
                higher = curve.type === 'bspline_curve'
                    ? BsplineCurve.evaluateLocalDerivatives(curve, parameter, 3, { clampParameter: false })?.[3] ?? [0, 0]
                    : state.d3 ?? curve.derivative?.(parameter, 3) ?? [0, 0]
            }
            if (magnitude(higher) > tolerance) {
                const neighbor = parameter - first < step ? parameter + step : parameter - step
                const before = curve.value(Math.min(parameter, neighbor))
                const after = curve.value(Math.max(parameter, neighbor))
                const direction = higher[0] * (after[0] - before[0]) + higher[1] * (after[1] - before[1])
                tangent = direction < 0 ? [-higher[0], -higher[1]] : higher
            } else {
                const forward = parameter - first < 2 * step
                const p1 = curve.value(forward ? parameter : parameter - 2 * step)
                const p2 = curve.value(forward ? parameter + step : parameter - step)
                const p3 = curve.value(forward ? parameter + 2 * step : parameter)
                tangent = [0, 1].map((axis) => forward
                    ? -3 * p1[axis] + 4 * p2[axis] - p3[axis]
                    : p1[axis] - 4 * p2[axis] + 3 * p3[axis])
            }
            speed = magnitude(tangent)
        }
        if (speed <= 1e-20) {
            return null
        }
        return ((state.point[0] - target[0]) * tangent[0] + (state.point[1] - target[1]) * tangent[1]) / speed
    }

    /**
     * Evaluates F and DF, including the finite-difference singular branch.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {{ value: number, derivative: number }|null} Value, or null when unavailable.
     */
    function values(parameter) {
        const residual = value(parameter)
        if (residual === null) {
            return null
        }
        const { point, d1, d2 } = curve.derivatives(parameter)
        const speed = magnitude(d1)
        let derivative
        if (speed <= tolerance) {
            const step = Math.max(span * 0.01, 1e-7)
            const forward = parameter - first < 2 * step
            const middle = value(forward ? parameter + step : parameter - step)
            const outer = value(forward ? parameter + 2 * step : parameter - 2 * step)
            if (middle === null || outer === null) {
                return null
            }
            derivative = forward
                ? (-3 * residual + 4 * middle - outer) / (2 * step)
                : (outer - 4 * middle + 3 * residual) / (2 * step)
        } else {
            const x = point[0] - target[0]
            const y = point[1] - target[1]
            derivative = speed + (x * d2[0] + y * d2[1]) / speed
                - residual * (d1[0] * d2[0] + d1[1] * d2[1]) / (speed * speed)
        }
        lastParameter = parameter
        return { value: residual, derivative }
    }

    return {
        value,
        values,
        /**
         * Returns the retained parameter used by solver state capture.
         * @returns {number} Value.
         */
        get parameter() {
            return lastParameter
        }
    }
}

/**
 * Samples the eleven-point derivative magnitude tolerance across the full domain.
 * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `derivatives`.
 * @returns {number} Value.
 */
function searchDerivativeTolerance(curve) {
    let maximum = -2e100
    const step = (curve.domain[1] - curve.domain[0]) / 10
    for (let index = 0; index <= 10; index += 1) {
        const parameter = Math.min(curve.domain[0] + index * step, curve.domain[1])
        const tangent = curve.type === 'bspline_curve'
            ? BsplineCurve.evaluateDerivatives(curve, parameter, 1)[1]
            : curve.derivatives(parameter).d1
        if (tangent.some((component) => Math.abs(component) >= 1e100)) {
            continue
        }
        const speed = magnitude(tangent)
        if (speed > maximum) {
            maximum = speed
        }
    }
    return Math.max(maximum * 1e-12, 1e-20)
}

/**
 * Calculates 2D vector magnitude with the multiplication and addition order.
 * @param {number[]} vector Direction or displacement components used by the computation.
 * @returns {number} Value.
 */
function magnitude(vector) {
    return Math.sqrt(vector[0] * vector[0] + vector[1] * vector[1])
}
