import { TransferredEdgeRange } from '../transfer/transferred-edge-parameter-range.mjs'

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
