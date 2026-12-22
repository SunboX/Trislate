import { projectPlanarCurveParameter } from '../intersections/curve-intersection-projection.mjs'

/**
 * Clips intervals where a B-spline follows a finite line segment. Sort the endpoints
 * by line parameter before clipping. At a cut, project the line endpoint onto the
 * spline and constrain the resulting parameter to the overlapping interval.
 * @param {object} spline Complete polynomial basis.
 * @param {object} adaptor Evaluator for positions and derivatives through second order.
 * @param {number[]} bounds Adaptor bounds.
 * @param {number[][]} intervals Spline parameter intervals where the line equation vanishes.
 * @param {object} line Normalized line.
 * @param {number[]} range Line domain.
 * @param {number} tolerance Line endpoint tolerance.
 * @returns {number[][][]} Ordered line/curve endpoint parameter pairs.
 */
export function clipLineBsplineNullSegments(spline, adaptor, bounds, intervals, line, range, tolerance) {
    /**
     * Evaluates the line in the shared plane.
     * @param {number} parameter Signed distance from the line origin.
     * @returns {number[]} Two coordinates of the point on the line.
     */
    const lineValue = (parameter) => line.origin.map((value, axis) => value + parameter * line.direction[axis])
    const endpoints = range.map(lineValue)
    /**
     * Computes planar Euclidean distance.
     * @param {number[]} a First planar point.
     * @param {number[]} b Second planar point.
     * @returns {number} Separation in the line coordinate system.
     */
    const distance = (a, b) => Math.sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]))
    /**
     * Tests the endpoint tolerance without snapping accepted parameters.
     * @param {number} parameter Projected position on the line.
     * @returns {boolean} Whether the original parameter can be retained.
     */
    const accepts = (parameter) =>
        !(parameter < range[0] && distance(lineValue(parameter), endpoints[0]) > tolerance) &&
        !(parameter > range[1] && distance(lineValue(parameter), endpoints[1]) > tolerance)
    const curve = {
        ...spline,
        domain: bounds,
        value: adaptor.value,
        /**
         * Supplies the projector with position, tangent and second derivative at the same parameter.
         * @param {number} parameter Trial parameter in the spline domain.
         * @returns {{point: number[], d1: number[], d2: number[]}} Point and derivatives in the shared plane.
         */
        derivatives(parameter) {
            const [point, d1, d2] = adaptor.derivatives(parameter, 2)
            return { point, d1, d2 }
        }
    }
    const result = []
    for (const interval of intervals) {
        const pairs = interval.map((parameter) => {
            const point = adaptor.value(parameter)
            return [(point[0] - line.origin[0]) * line.direction[0] + (point[1] - line.origin[1]) * line.direction[1], parameter]
        })
        if (pairs[0][0] > pairs[1][0]) {
            pairs.reverse()
        }
        const firstAccepted = accepts(pairs[0][0]),
            lastAccepted = accepts(pairs[1][0])
        if (!firstAccepted && !lastAccepted && !(pairs[0][0] < range[0] && pairs[1][0] > range[1])) {
            continue
        }
        /**
         * Projects a line endpoint onto the spline and clamps the result to the overlap.
         * @param {number} parameter Endpoint of the bounded line domain.
         * @returns {number[]} Paired line and spline parameters.
         */
        function clip(parameter) {
            const first = Math.min(pairs[0][1], pairs[1][1]),
                last = Math.max(pairs[0][1], pairs[1][1])
            return [parameter, Math.max(first, Math.min(last, projectPlanarCurveParameter(curve, lineValue(parameter), first, last)))]
        }
        result.push([firstAccepted ? pairs[0] : clip(range[0]), lastAccepted ? pairs[1] : clip(range[1])])
    }
    return result
}
