import { InverseTrigonometry } from '../../surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { Trigonometry } from '../../surfaces/analytic/numeric/trigonometry.mjs'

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
