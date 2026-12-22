import { BsplineKnotInsertion } from '../../../../brep/curves/bspline-knot-insertion.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { BoundsMath } from './bounds-utils.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'

/** Accumulates circular and elliptical support bounds over cylinder ranges. */
export class CylinderSupportBounds {
    /**
     * Applies cylinder bounds calculation's two latitude circle boxes.
     * Constant-V cylinder circle reconstructs orthonormal frame, translates the first circle by lower V bound, then
     * translates that circle by upper V bound-lower V bound. Direct surface evaluation changes the
     * last bits of support vertices and therefore the shape's relative mesh budget.
     * @param {object} surface Cylindrical frame and radius in the bounding coordinate unit.
     * @param {number[]} minUv Restricted adaptor's minimum U/V.
     * @param {number[]} maxUv Restricted adaptor's maximum U/V.
     * @returns {{min:number[],max:number[]}} Raw support bounds before 3D bounding box gap.
     */
    static resolveCylinderRangeSupportBounds(surface, minUv, maxUv) {
        const xAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(surface.zAxis, Vector3.cross(surface.xAxis, surface.zAxis)))
        const yAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(surface.zAxis, xAxis))
        const firstOrigin = surface.origin.map((value, axis) => value + minUv[1] * surface.zAxis[axis])
        const secondOrigin = firstOrigin.map((value, axis) => value + (maxUv[1] - minUv[1]) * surface.zAxis[axis])
        const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        for (const origin of [firstOrigin, secondOrigin]) {
            CylinderSupportBounds.accumulateCircleBounds({ origin, xAxis, yAxis, radius: surface.radius }, minUv[0], maxUv[0], box)
        }
        return box
    }

    /**
     * Applies unit direction's exact-unit fast path and direct square-root normalization.
     * @param {number[]} direction Direction used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static normalizedUnitDirection(direction) {
        const squared = direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]
        if (squared === 1) {
            return direction
        }
        const length = Math.sqrt(squared)
        return direction.map((value) => value / length)
    }

    /**
     * Bounds a restricted circle using analytic bounding box expansion(circle)'s per-axis extrema.
     * @param {object} circle Circle used by the operation.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {{ min: number[], max: number[] }} box Box used by the operation.
     * @returns {void}
     */
    static accumulateCircleBounds(circle, first, last, box) {
        CylinderSupportBounds.#accumulateConicBounds(circle, first, last, box, false)
    }

    /**
     * Bounds a restricted ellipse using analytic bounding box expansion(ellipse)'s radius-weighted extrema.
     * @param {unknown} ellipse Ellipse used by the operation.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown} last Last operand in the calculation.
     * @param {object} box Box used by the operation.
     * @returns {void}
     */
    static accumulateEllipseBounds(ellipse, first, last, box) {
        CylinderSupportBounds.#accumulateConicBounds(ellipse, first, last, box, true)
    }

    /**
     * Shares geometric bounds's interval and extrema traversal while preserving each conic's arithmetic.
     * @param {object} circle Input circle supplying `origin`, `radius`, `xAxis`.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {object} box Input box supplying `min`, `max`.
     * @param {boolean} ellipse Whether to ellipse.
     * @returns {void}
     */
    static #accumulateConicBounds(circle, first, last, box, ellipse) {
        const xRadius = ellipse ? circle.majorRadius : circle.radius
        const yRadius = ellipse ? circle.minorRadius : circle.radius
        const periodLimit = FULL_TURN - BsplineKnotInsertion.knotComparisonEpsilon(FULL_TURN)
        if (last - first > periodLimit) {
            first = 0
            last = FULL_TURN
        } else {
            first -= Math.floor(first / FULL_TURN) * FULL_TURN
            if (FULL_TURN - first < Number.EPSILON) {
                first -= FULL_TURN
            }
            last -= Math.floor((last - first) / FULL_TURN) * FULL_TURN
            if (last - first < Number.EPSILON) {
                last += FULL_TURN
            }
        }
        if (last - first < periodLimit) {
            for (const parameter of [first, last]) {
                const a1 = xRadius * Trigonometry.cos(parameter)
                const a2 = yRadius * Trigonometry.sin(parameter)
                BoundsMath.accumulatePoint(
                    circle.origin.map((value, axis) => a1 * circle.xAxis[axis] + a2 * circle.yAxis[axis] + value),
                    box.min,
                    box.max
                )
            }
        }
        for (let axis = 0; axis < 3; axis++) {
            const x = circle.xAxis[axis]
            const y = circle.yAxis[axis]
            let firstExtreme =
                Math.abs(x) > 2.2250738585072014e-308
                    ? CylinderSupportBounds.#inPeriod(Trigonometry.atan(ellipse ? (yRadius * y) / (xRadius * x) : y / x), 0)
                    : Math.PI / 2
            let lastExtreme = firstExtreme <= Math.PI ? firstExtreme + Math.PI : firstExtreme - Math.PI
            let low = xRadius * Trigonometry.cos(firstExtreme) * x + yRadius * Trigonometry.sin(firstExtreme) * y + circle.origin[axis]
            let high = xRadius * Trigonometry.cos(lastExtreme) * x + yRadius * Trigonometry.sin(lastExtreme) * y + circle.origin[axis]
            if (low > high) {
                const savedValue = low
                low = high
                high = savedValue
                const savedParameter = firstExtreme
                firstExtreme = lastExtreme
                lastExtreme = savedParameter
            }
            if (last - first >= periodLimit || CylinderSupportBounds.#inPeriod(firstExtreme, first) <= last) {
                box.min[axis] = Math.min(box.min[axis], low)
            }
            if (last - first >= periodLimit || CylinderSupportBounds.#inPeriod(lastExtreme, first) <= last) {
                box.max[axis] = Math.max(box.max[axis], high)
            }
        }
    }

    /**
     * Applies periodic parameter wrapping's upward-period representative.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} first First scalar in the calculation.
     * @returns {number} Value.
     */
    static #inPeriod(parameter, first) {
        const period = first + FULL_TURN - first
        return Math.max(first, parameter + period * Math.ceil((first - parameter) / period))
    }
}

const FULL_TURN = Math.PI * 2
