import { projectPlanarCurveParameter } from '../intersections/curve-polygons.mjs'
import { TransferredEdgeRange } from '../transfer/edge-ranges.mjs'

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

/**
 * Builds the shared 3D line and the face-local 2D line for a STEP POLY_LOOP segment.
 * The first occurrence of a point pair defines the 3D direction. Each incident face
 * projects both source points and normalizes their planar direction independently,
 * even when the loop is slightly nonplanar.
 * @param {object} edge Oriented faceted occurrence or an edge produced by a topology split.
 * @param {object} plane Supporting plane in source units.
 * @param {number} scale Document length-to-working-millimetre factor.
 * @returns {object|null} Working interval, curves and evaluators, or null for a degenerate or inapplicable edge.
 */
export function transferPolyloopLine(edge, plane, scale) {
    if (edge?.sourceCurveType !== 'POLY_LOOP' || edge.curveType !== 'LINE' || edge.curve) {
        return null
    }

    const sourceStart = edge.polylineSourceStart ?? (edge.curveMatchesEdgeOrientation === false ? edge.end : edge.start)
    const sourceEnd = edge.polylineSourceEnd ?? (edge.curveMatchesEdgeOrientation === false ? edge.start : edge.end)
    const start = edge.polylineCurveOrigin ?? sourceStart
    const end = edge.polylineCurveEnd ?? sourceEnd
    const origin = start.map((value) => value * scale)
    const axis = end.map((value, index) => value * scale - origin[index])
    const length = Math.sqrt(axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2])
    if (!(length > 0)) {
        return null
    }

    const direction = axis.map((value) => value / length)
    const curve = { type: 'line', origin, direction }
    const sourceCurve = {
        type: 'line',
        origin: start,
        direction,
        displacedLineTransfer: { scale, workingOrigin: origin, workingDirection: direction }
    }
    const range = TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, scale, 'curve') ??
        TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')?.map((value) => value * scale) ?? [0, length]
    const planeOrigin = plane.origin.map((value) => value * scale)

    /**
     * Projects the source point onto the plane axes in working units.
     * @param {number[]} source Vertex in document coordinates.
     * @returns {number[]} Local plane coordinates in working millimetres.
     */
    function planeUv(source) {
        const point = source.map((value) => value * scale)
        return [plane.xAxis, plane.yAxis].map((axis) => {
            const translation = -planeOrigin[0] * axis[0] - planeOrigin[1] * axis[1] - planeOrigin[2] * axis[2]
            return axis[0] * point[0] + axis[1] * point[1] + axis[2] * point[2] + translation
        })
    }

    const forward = edge.polylineCurveForward !== false
    const uv = planeUv(forward ? sourceStart : sourceEnd)
    const other = planeUv(forward ? sourceEnd : sourceStart)
    const dx = other[0] - uv[0]
    const dy = other[1] - uv[1]
    const uvLength = Math.sqrt(dx * dx + dy * dy)
    if (!(uvLength > 0)) {
        return null
    }

    const uvDirection = [dx / uvLength, dy / uvLength]
    const pcurve = {
        type: 'line',
        origin: uv,
        direction: uvDirection,
        /**
         * Evaluates the incident face's 2D line at the shared 3D line parameter.
         * @param {number} parameter Signed distance in working millimetres.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv(parameter) {
            return uv.map((value, index) => parameter * uvDirection[index] + value)
        }
    }
    return {
        sourceCurve,
        curve,
        range,
        pcurve,
        /**
         * Evaluates the shared line in working millimetres.
         * @param {number} parameter Signed distance from its origin.
         * @returns {number[]} XYZ coordinates at the requested curve parameter.
         */
        value3d(parameter) {
            return origin.map((value, index) => parameter * direction[index] + value)
        },
        reversed: forward !== (edge.curveMatchesEdgeOrientation !== false)
    }
}
