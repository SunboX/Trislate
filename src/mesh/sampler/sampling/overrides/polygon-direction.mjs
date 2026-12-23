import { PlanarGeometry } from '../../planar/geometry-utils.mjs'

/**
 * Compares the direction of a shared edge polygon with one occurrence of its edge.
 * A closed edge starts and ends at the same vertex, so only its retained curve parameters tell both directions apart.
 * @param {{start: number[], end: number[], parameters?: number[]}} polygon Shared polygon in the direction of the face that published it.
 * @param {object} edge Edge occurrence of the current face.
 * @returns {boolean|null} Whether both run in the same direction, or null when they do not share their vertices.
 */
export function isPolygonForward(polygon, edge) {
    const forward = PlanarGeometry.pointsEqual(polygon.start, edge.start) && PlanarGeometry.pointsEqual(polygon.end, edge.end)
    const backward = PlanarGeometry.pointsEqual(polygon.start, edge.end) && PlanarGeometry.pointsEqual(polygon.end, edge.start)
    if (forward && backward && polygon.parameters?.length > 1) {
        return polygon.parameters.at(-1) > polygon.parameters[0] === (edge.curveMatchesEdgeOrientation !== false)
    }
    return forward || (backward ? false : null)
}
