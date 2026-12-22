import { InverseTrigonometry } from '../../surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { resolvePlanarBsplineBounds } from '../geometry/bspline-bounds.mjs'

/** Bounds planar wire edges for intersection classification. */
export class WireIntersectionBounds {
    // UV bounding box construction uses linear tolerance on each working pcurve, independently of the source length unit.
    static #INTERSECTION_BOX_GAP = 1e-7

    /**
     * Builds the finite 2D curve bounds box for a physical edge on its plane.
     * @param {object} edge Stored working pcurve and its increasing edge interval.
     * @returns {{min:number[],max:number[]}|null} Unenlarged extrema, or no usable bound.
     */
    static boundPlanarIntersectionEdge(edge) {
        const { pcurve, range } = edge
        if (!pcurve) {
            return null
        }
        let [first, last] = range
        if (!Number.isFinite(first) || !Number.isFinite(last) || first > last) {
            return null
        }
        if (pcurve.type === 'bspline_curve') {
            const knots = pcurve.knotVector
            const lower = pcurve.periodic ? knots[0] : knots[pcurve.degree]
            const upper = pcurve.periodic ? knots.at(-1) : knots[pcurve.controlPoints.length]
            // UV bounding box construction loads the untrimmed spline adaptor if either end extrapolates.
            if (first < lower || last > upper) {
                [first, last] = [lower, upper]
            }
            return resolvePlanarBsplineBounds(pcurve, first, last, 0)
        }
        if (pcurve.type !== 'line' && pcurve.type !== 'circle' && pcurve.type !== 'ellipse') {
            return null
        }
        const start = pcurve.evaluateUv(first)
        const box = { min: start.slice(), max: start.slice() }
        if (first === last) {
            return box
        }
        WireIntersectionBounds.#includePoint(box, pcurve.evaluateUv(last))
        if (pcurve.type === 'line') {
            return box
        }

        let from = WireIntersectionBounds.#inPeriod(first)
        if (Math.abs(from) < 1e-12) {
            from = 0 // Snap angles within 1e-12 radians of the seam.
        }
        let to = from + (last - first)
        if (Math.abs(to - PERIOD) < 1e-12) {
            to = PERIOD
        }
        // 2D curve bounds calculation finds the two extrema of each coordinate, then places the stations in the arc's period.
        for (let axis = 0; axis < 2; axis++) {
            const bx = (axis === 0 ? 1 : -1) * pcurve.majorRadius * pcurve.xAxis[axis]
            const by = (axis === 0 ? -1 : 1) * pcurve.minorRadius * pcurve.yAxis[axis]
            const norm = Math.sqrt(bx * bx + by * by)
            let angle = InverseTrigonometry.acos(bx / norm)
            if (by / norm < 0) {
                angle = PERIOD - angle
            }
            for (let root of [WireIntersectionBounds.#inPeriod(PERIOD - angle), WireIntersectionBounds.#inPeriod(Math.PI - angle)]) {
                if (root < from) {
                    root += PERIOD
                }
                if (root <= to) {
                    WireIntersectionBounds.#includePoint(box, pcurve.evaluateUv(root))
                }
            }
        }
        return box
    }

    /**
     * Rebuilds one wire and its private edge boxes before intersection or following a modifying pair.
     * @param {object[]} wire Physical occurrences in the working traversal.
     * @returns {{min:number[],max:number[]}|null} Complete wire bounds, or no rejection when a bound is unavailable.
     */
    static boundPlanarIntersectionWire(wire) {
        const box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
        let complete = true
        for (const edge of wire) {
            edge.intersectionBox = WireIntersectionBounds.boundPlanarIntersectionEdge(edge)
            if (!edge.intersectionBox) {
                complete = false
                continue
            }
            WireIntersectionBounds.#includePoint(box, edge.intersectionBox.min)
            WireIntersectionBounds.#includePoint(box, edge.intersectionBox.max)
        }
        return complete && box.min[0] <= box.max[0] ? box : null
    }

    /**
     * Applies finite 2D bounding box exclusion test in its original subtraction order before adding both working-unit gaps.
     * @param {object} first First operand with `min`, `max`.
     * @param {object} second Second operand with `max`, `min`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static planarIntersectionBoxesDisjoint(first, second) {
        if (!first || !second) {
            return false
        }
        const gap = WireIntersectionBounds.#INTERSECTION_BOX_GAP + WireIntersectionBounds.#INTERSECTION_BOX_GAP
        return (
            first.min[0] - second.max[0] > gap ||
            second.min[0] - first.max[0] > gap ||
            first.min[1] - second.max[1] > gap ||
            second.min[1] - first.max[1] > gap
        )
    }

    /**
     * Updates the bounds with strict comparisons, retaining the first signed zero on equality.
     * @param {object} box Input box supplying `min`, `max`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {void}
     */
    static #includePoint(box, uv) {
        for (let axis = 0; axis < 2; axis++) {
            if (uv[axis] < box.min[axis]) {
                box.min[axis] = uv[axis]
            }
            if (uv[axis] > box.max[axis]) {
                box.max[axis] = uv[axis]
            }
        }
    }

    /**
     * Applies periodic curve range adjustment, including the canonical zero endpoint.
     * @param {number} value Input value to evaluate or validate.
     * @returns {number} Value.
     */
    static #inPeriod(value) {
        let adjusted = value
        if (value < 0) {
            adjusted = value + (1 + Math.trunc(-value / PERIOD)) * PERIOD
        } else if (value > PERIOD) {
            adjusted = value - Math.trunc(value / PERIOD) * PERIOD
        }
        return adjusted === PERIOD ? 0 : adjusted
    }
}

const PERIOD = 2 * Math.PI
