import { PolygonInterference } from '../../topology/faces/polygon-interference.mjs'
import { PlanarCurveIntersections } from '../../intersections/curve-intersections.mjs'
import { createPlanarBsplineAdaptor } from '../geometry/bspline-adaptor.mjs'
import { prepareSelfIntersectionPolygon } from '../../intersections/curve-intersection-polygons.mjs'

/**
 * Finds isolated self-intersections of one planar pcurve.
 * Tangency zones require the separate recursive branch and return null.
 * @param {object} curve Stateful pcurve adaptor.
 * @param {number[]} range Original retained edge domain.
 * @returns {number[][]|null} Self-intersection parameters, or unsupported tangency.
 */
export function findPlanarSelfIntersectionParameters(curve, range) {
    const adaptor = createPlanarBsplineAdaptor(curve, curve.domain)
    curve = {
        ...curve,
        /**
         * Evaluates the pcurve using its retained polynomial span.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {unknown} Value produced by the current operation.
         */
        value(parameter) {
            return adaptor.value(parameter).slice(0, 2)
        },
        /**
         * Evaluates Newton and root acceptance through first derivative, independently of point evaluation.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ point: unknown, d1: unknown }} Value.
         */
        derivatives(parameter) {
            const [point, d1] = adaptor.derivatives(parameter, 1)
            return { point: point.slice(0, 2), d1: d1.slice(0, 2) }
        }
    }
    const polygon = prepareSelfIntersectionPolygon(curve, range)
    const points = polygon.points
    const reference = [points[1][0] - points[0][0], points[1][1] - points[0][1]]
    if (!points.slice(2).some((point, index) =>
        (point[0] - points[index + 1][0]) * reference[0] + (point[1] - points[index + 1][1]) * reference[1] < 0)) {
        return []
    }
    const interference = PolygonInterference.compute(polygon)
    if (interference.tangentZones.length) {
        return null
    }
    const ordered = interference.sectionPoints.toSorted(
        (a, b) => a.first.segmentIndex - b.first.segmentIndex || a.second.segmentIndex - b.second.segmentIndex
    )
    const result = []
    const status = {}
    for (let index = 0; index < ordered.length; index += 1) {
        const point = ordered[index], next = ordered[index + 1]
        if (next && point.first.segmentIndex === next.first.segmentIndex && point.second.segmentIndex === next.second.segmentIndex) {
            continue
        }
        if (Math.abs(point.first.segmentIndex - point.second.segmentIndex) <= 1) {
            continue
        }
        const root = PlanarCurveIntersections.refineSectionPoint(curve, polygon, point.first, curve, polygon, point.second, 1e-10, status)
        if (!root || Math.abs(root[0] - root[1]) <= 1e-9) {
            continue
        }
        const first = curve.derivatives(root[0]).point, second = curve.derivatives(root[1]).point
        const dx = first[0] - second[0], dy = first[1] - second[1]
        if (Math.sqrt(dx * dx + dy * dy) > 1e-10) {
            continue
        }
        if (result.some((other) => Math.abs(other[0] - root[0]) <= 1e-9 && Math.abs(other[1] - root[1]) <= 1e-9)) {
            continue
        }
        result.push(root)
    }
    return result.toSorted((a, b) => a[0] - b[0])
}
