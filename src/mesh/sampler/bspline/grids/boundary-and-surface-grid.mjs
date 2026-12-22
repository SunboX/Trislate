import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../polygons/sample.mjs'

/**
 * Evaluates one normalized tangent along a surface iso curve using finite differences.
 *
 * @param {object} surface Hosting surface descriptor.
 * @param {0|1} fixedAxis Axis kept constant.
 * @param {number} fixedParam Fixed-axis parameter value.
 * @param {number} controlParam Varying-axis parameter value.
 * @param {number} lowerBound Lower varying-axis bound.
 * @param {number} upperBound Upper varying-axis bound.
 * @returns {number[]} Unit tangent vector.
 * @private
 */
export function evaluateSurfaceIsoTangent(surface, fixedAxis, fixedParam, controlParam, lowerBound, upperBound) {
    const step = Math.max((upperBound - lowerBound) * 1e-4, 1e-5)
    const lowerControl = Math.max(lowerBound, controlParam - step)
    const upperControl = Math.min(upperBound, controlParam + step)
    const lowerPoint = AnalyticGeometry.evaluateSurface(surface, fixedAxis === 0 ? [fixedParam, lowerControl] : [lowerControl, fixedParam]).position
    const upperPoint = AnalyticGeometry.evaluateSurface(surface, fixedAxis === 0 ? [fixedParam, upperControl] : [upperControl, fixedParam]).position
    return CircularRailSampling.normalizeVector(Vector3.subtract(upperPoint, lowerPoint))
}

/**
 * Collects the interior UV nodes produced by one filtered face-wide parameter product.
 *
 * @param {number[][]} boundaryUvs Ordered trim-boundary UV coordinates.
 * @param {number[]} uParams Retained U parameters.
 * @param {number[]} vParams Retained V parameters.
 * @returns {number[][]} Interior UV nodes.
 * @private
 */
export function collectSurfaceParamGridInteriorUvs(boundaryUvs, uParams, vParams) {
    const interiorUvs = []
    // NURBS surface node generation preserves the full U-major product.
    // Register every point classified as inside the domain, including
    // repeated IDs. Delaunay vertex insertion retries those IDs and updates element/link lineage.
    for (const uValue of uParams) {
        for (const vValue of vParams) {
            const uv = [uValue, vValue]
            if (PlanarGeometry.pointInsidePolygon(uv, boundaryUvs) && !StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, boundaryUvs)) {
                interiorUvs.push(uv)
            }
        }
    }
    return interiorUvs
}
