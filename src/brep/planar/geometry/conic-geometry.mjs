import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { InverseTrigonometry, Trigonometry } from '../../surfaces/analytic/numeric/elementary-functions.mjs'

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

/** Evaluates and classifies circular curves in a planar support frame. */
export class PlanarCircleGeometry {
    /**
     * Computes the dot product of two 2D vectors.
     * @param {number[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static dot(a, b) {
        return a[0] * b[0] + a[1] * b[1]
    }

    /**
     * Computes the signed cross product of two 2D vectors.
     * @param {unknown[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static cross(a, b) {
        return a[0] * b[1] - a[1] * b[0]
    }

    /**
     * Computes 2D point squared distance without rescaling or an intermediate square root.
     * @param {unknown[]} a First sequence in the calculation.
     * @param {unknown[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static squareDistance(a, b) {
        const x = a[0] - b[0]
        const y = a[1] - b[1]
        return x * x + y * y
    }

    /**
     * Classifies a 2D coordinate frame's orientation in the supporting plane.
     * @param {object} circle Input circle supplying `xAxis`, `yAxis`.
     * @returns {boolean} Whether the input meets the direct condition.
     */
    static isDirect(circle) {
        return PlanarCircleGeometry.cross(circle.xAxis, circle.yAxis) > 0
    }

    /**
     * Computes the signed angle between directions or vectors using the caller's angle threshold.
     * @param {number} cosine Cosine used by the operation.
     * @param {number} sine Sine used by the operation.
     * @param {number} switchCosine Switch cosine used by the operation.
     * @returns {number} Value.
     */
    static signedAngle(cosine, sine, switchCosine) {
        if (cosine > -switchCosine && cosine < switchCosine) {
            return sine > 0 ? InverseTrigonometry.acos(cosine) : -InverseTrigonometry.acos(cosine)
        }
        if (cosine > 0) {
            return InverseTrigonometry.asin(sine)
        }
        return sine > 0 ? Math.PI - InverseTrigonometry.asin(sine) : -Math.PI - InverseTrigonometry.asin(sine)
    }

    /**
     * Evaluates a point using the stored axes of the original or reversed circle.
     * @param {object} circle Input circle supplying `majorRadius`, `xAxis`, `yAxis`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    static value(circle, parameter) {
        const x = circle.majorRadius * Trigonometry.cos(parameter)
        const y = circle.majorRadius * Trigonometry.sin(parameter)
        return [x * circle.xAxis[0] + y * circle.yAxis[0] + circle.origin[0], x * circle.xAxis[1] + y * circle.yAxis[1] + circle.origin[1]]
    }

    /**
     * Evaluates the circle through second order for intersection or boundary classification.
     * @param {object} circle Input circle supplying `xAxis`, `yAxis`, `majorRadius`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {{ point: unknown[], tangent: number[], second: number[] }} Value.
     */
    static derivatives(circle, parameter) {
        const x = circle.majorRadius * Trigonometry.cos(parameter)
        const y = circle.majorRadius * Trigonometry.sin(parameter)
        const radialX = x * circle.xAxis[0] + y * circle.yAxis[0]
        const radialY = x * circle.xAxis[1] + y * circle.yAxis[1]
        const point = [radialX + circle.origin[0], radialY + circle.origin[1]]
        return {
            point,
            tangent: [-y * circle.xAxis[0] + x * circle.yAxis[0], -y * circle.xAxis[1] + x * circle.yAxis[1]],
            second: [-radialX, -radialY]
        }
    }

    /**
     * Recovers the phase of a 2D point while preserving seam and near-zero angle conventions.
     * @param {object} circle Input circle supplying `origin`, `xAxis`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number} Value.
     */
    static parameter(circle, point) {
        const x = point[0] - circle.origin[0]
        const y = point[1] - circle.origin[1]
        const magnitude = Math.sqrt(x * x + y * y)
        const direction = [x / magnitude, y / magnitude]
        let phase = PlanarCircleGeometry.signedAngle(PlanarCircleGeometry.dot(circle.xAxis, direction), PlanarCircleGeometry.cross(circle.xAxis, direction), 0.70710678118655)
        if (!PlanarCircleGeometry.isDirect(circle)) {
            phase = -phase
        }
        while (phase < -Number.EPSILON) {
            phase += period
        }
        while (phase > period) {
            phase -= period
        }
        return phase < 0 ? 0 : phase
    }
}

const period = Math.PI * 2

const resolution = 2.2250738585072014e-308

/**
 * Classifies an intersection as head, middle or end using the domain point and retained parameter.
 * @param {unknown} point Point used for this evaluation or geometric test.
 * @param {number} phase Phase used by the operation.
 * @param {number[]} range Parameter interval used by the evaluation.
 * @param {unknown[]} ends Ends used by the operation.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @returns {number} Value.
 */
export function positionOnDomain(point, phase, range, ends, tolerance) {
    const first = Math.sqrt(PlanarCircleGeometry.squareDistance(point, ends[0])) <= tolerance
    const last = Math.sqrt(PlanarCircleGeometry.squareDistance(point, ends[1])) <= tolerance
    if (first && last) {
        return Math.abs(phase - range[1]) < Math.abs(phase - range[0]) ? 2 : 0
    }
    return first ? 0 : last ? 2 : 1
}

/**
 * Distinguishes crossing and tangency at a line-circle intersection.
 * @param {{ point: unknown[], tangent: number[], second: number[] }} a First sequence with `tangent`, `second`.
 * @param {object} b Second operand with `tangent`, `second`.
 * @param {number} firstPosition First position used by the operation.
 * @param {number} secondPosition Second position used by the operation.
 * @returns {unknown[][]} Value.
 */
export function transitions(a, b, firstPosition, secondPosition) {
    const det = PlanarCircleGeometry.cross(a.tangent, b.tangent)
    const firstNorm = Math.sqrt(PlanarCircleGeometry.dot(a.tangent, a.tangent))
    const secondNorm = Math.sqrt(PlanarCircleGeometry.dot(b.tangent, b.tangent))
    if (Math.abs(det) > 1e-8 * (firstNorm * secondNorm)) {
        return [
            [firstPosition, det < 0 ? 0 : 1],
            [secondPosition, det < 0 ? 1 : 0]
        ]
    }
    const opposite = PlanarCircleGeometry.dot(a.tangent, b.tangent) < 0
    const normal = [-a.tangent[1] / firstNorm, a.tangent[0] / firstNorm]
    const firstCurvature = PlanarCircleGeometry.dot(normal, a.second)
    const secondCurvature = PlanarCircleGeometry.dot(normal, b.second)
    let firstSituation = 2
    let secondSituation = 2
    if (Math.abs(firstCurvature - secondCurvature) > resolution) {
        secondSituation = secondCurvature > firstCurvature ? 0 : 1
        firstSituation = opposite ? secondSituation : 1 - secondSituation
    }
    return [
        [firstPosition, 2, true, firstSituation, opposite],
        [secondPosition, 2, true, secondSituation, opposite]
    ]
}

/** Constructs the frame and transition ordering used by the planar classifier. */
export class PlanarClassifierGeometry {
    /**
     * Applies local boundary geometry for a regular line, circle or spline tangent.
     * Compute the principal normal using the second derivative and a squared angular test
     * when curvature is nonzero. Its singular higher-derivative branch is deferred.
     * @param {object} curve Planar curve.
     * @param {number} parameter Intersection parameter.
     * @returns {{tangent:number[],normal:number[],curvature:number}|null} Local geometry or unsupported singular tangent.
     */
    static resolvePlanarClassifierGeometry(curve, parameter) {
        let first, second
        if (curve.type === 'line') {
            first = curve.direction
            second = [0, 0]
        } else if (curve.type === 'circle') {
            const derivatives = PlanarCircleGeometry.derivatives(curve, parameter)
            first = derivatives.tangent
            second = derivatives.second
        } else {
            const derivatives = BsplineCurve.evaluateLocalDerivatives(curve, parameter, 2, { clampParameter: false })
            if (!derivatives) {
                return null
            }
            first = derivatives[1]
            second = derivatives[2]
        }
        const squaredFirst = first[0] * first[0] + first[1] * first[1]
        const squaredSecond = second[0] * second[0] + second[1] * second[1]
        const squaredTolerance = PARAMETRIC_COINCIDENCE_TOLERANCE * PARAMETRIC_COINCIDENCE_TOLERANCE
        if (!(squaredFirst > squaredTolerance)) {
            return null
        }
        const speed = Math.sqrt(squaredFirst)
        const tangent = [first[0] / speed, first[1] / speed]
        const cross = first[0] * second[1] - first[1] * second[0]
        const squaredCross = cross * cross
        let curvature = 0
        if (squaredSecond > squaredTolerance && squaredCross / squaredFirst / squaredSecond > squaredTolerance) {
            curvature = Math.sqrt(squaredCross) / squaredFirst / Math.sqrt(squaredFirst)
        }
        let normal = [tangent[1], -tangent[0]]
        if (curvature > PARAMETRIC_COINCIDENCE_TOLERANCE && Math.abs(curvature) < 1e100) {
            const dot = first[0] * second[0] + first[1] * second[1]
            const x = second[0] * squaredFirst - first[0] * dot
            const y = second[1] * squaredFirst - first[1] * dot
            const length = Math.sqrt(x * x + y * y)
            normal = [x / length, y / length]
        }
        // Lift both 2D unit directions into 3D and normalize again
        // before comparing their directions at the crossing.
        return { tangent: PlanarClassifierGeometry.normalizeDirection3d(tangent), normal: PlanarClassifierGeometry.normalizeDirection3d(normal), curvature }
    }

    /**
     * Lifts a 2D unit direction into 3D and normalizes it again.
     * @param {number[]} direction Two-dimensional direction.
     * @returns {number[]} Direction after the three-dimensional construction.
     */
    static normalizeDirection3d(direction) {
        const length = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1] + 0)
        return [direction[0] / length, direction[1] / length]
    }

    /**
     * Applies curve transition ordering for its straight reference ray.
     * Classification reads only the state before crossing, so the last transition
     * does not participate in this comparison.
     * @param {number[]} ray Normalized three-dimensional ray direction in XY.
     * @param {number} cosine Directed tangent comparison.
     * @param {object} next New normal and curvature.
     * @param {object} previous Retained first normal and curvature.
     * @returns {boolean} Whether the new boundary transition precedes the retained one.
     */
    static isPlanarTransitionBefore(ray, cosine, next, previous) {
        const first = ray[0] * next.normal[0] + ray[1] * next.normal[1] + 0
        const last = ray[0] * previous.normal[0] + ray[1] * previous.normal[1] + 0
        if (Math.abs(first) <= Number.EPSILON || Math.abs(last) <= Number.EPSILON) {
            const before = next.curvature < previous.curvature
            return cosine > 0 ? !before : before
        }
        if (first < 0) {
            return last > 0 || next.curvature > previous.curvature
        }
        return first > 0 && last > 0 && next.curvature < previous.curvature
    }
}

const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-7 * 0.01

/**
 * Finds distance extrema from a point to a bounded 2D circle.
 * The two candidate points lie on the line through the query and the center.
 * Only an endpoint snapped by periodic interval adjustment is rebuilt from its axis and parameter.
 * @param {object} circle Input circle supplying `xAxis`, `yAxis`, `origin`.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @param {[number, number]} interval Lower and upper parameters of the materialized circular arc.
 * @returns {[number, number, number, number][]} Retained extrema as parameter, X, Y, and squared distance, in traversal order.
 */
export function planarCircularExtrema(circle, point, [lower, upper]) {
    const [cx, cy] = circle.origin
    const x = cx - point[0]
    const y = cy - point[1]
    const distance = Math.sqrt(x * x + y * y)
    if (distance <= 1e-7) {
        return []
    }
    const radius = circle.majorRadius
    const dx = x / distance
    const dy = y / distance
    const far = [cx + radius * dx, cy + radius * dy]
    const near = [cx + -radius * dx, cy + -radius * dy]
    const farPhase = PlanarCircleGeometry.parameter(circle, far)
    const domainPeriod = lower + period - lower
    const parameterTolerance = radius > 1e-7 / 2 ? 2 * InverseTrigonometry.asin(1e-7 / (2 * radius)) : period
    const result = []
    for (const [phase, initialPoint] of [
        [farPhase, far],
        [farPhase + Math.PI, near]
    ]) {
        let value = phase - Math.floor((phase - lower) / domainPeriod) * domainPeriod
        if (value - lower < 1e-9) {
            value += domainPeriod
        }
        let q = initialPoint
        if (Math.abs(value - period - lower) < 1e-7) {
            value = lower
            const cosine = Trigonometry.cos(value)
            const sine = Trigonometry.sin(value)
            q = [
                cx + radius * (cosine * circle.xAxis[0] + sine * circle.yAxis[0]),
                cy + radius * (cosine * circle.xAxis[1] + sine * circle.yAxis[1])
            ]
        }
        if (lower - value >= 1e-7 || value - upper >= 1e-7) {
            continue
        }
        const canonical = Math.max(lower, value + domainPeriod * Math.ceil((lower - value) / domainPeriod))
        if (canonical < lower - parameterTolerance || canonical > upper + parameterTolerance) {
            continue
        }
        const px = point[0] - q[0]
        const py = point[1] - q[1]
        result.push([canonical, q[0], q[1], px * px + py * py])
    }
    return result
}
