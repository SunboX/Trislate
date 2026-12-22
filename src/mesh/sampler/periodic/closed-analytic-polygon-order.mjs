import { EllipseSampleParameters } from '../sampling/ellipse-sample-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'

/**
 * Converts a closed physical conic polygon to its edge occurrence traversal.
 * Edge discretization stores increasing 3D curve parameters; endpoint coordinates alone cannot
 * distinguish the two occurrences of a closed edge. Retained interior parameters
 * establish its direction before pcurve sampling assigns the endpoint parameters.
 * @param {object} edge Topological edge occurrence.
 * @param {number[][]} positions Polygon including both closing endpoint samples.
 * @returns {number[][]} Polygon in topological occurrence order.
 */
export function orientClosedAnalyticPolygon(edge, positions) {
    if (positions.length < 4 || !edge.start.every((value, axis) => value === edge.end[axis])) {
        return positions
    }
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const read =
        curve?.type === 'circle' ? CircleSampleParameters.getRetainedParameter : curve?.type === 'ellipse' ? EllipseSampleParameters.getRetainedParameter : null
    if (!read) {
        return positions
    }
    const first = read(positions[1], curve),
        last = read(positions.at(-2), curve)
    if (!Number.isFinite(first) || !Number.isFinite(last) || first === last) {
        return positions
    }
    return first < last !== (edge.curveMatchesEdgeOrientation !== false) ? positions.toReversed() : positions
}
