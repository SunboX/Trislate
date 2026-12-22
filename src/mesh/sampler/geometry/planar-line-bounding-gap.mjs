import { measurePlanarLineTolerance } from '../planar/line-tolerance.mjs'
import { PlanarAnalyticPcurve } from '../../../brep/planar/geometry/analytic-pcurve.mjs'
import { PlanarToleranceCache } from '../planar/transferred-tolerances.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'

/**
 * Resolves edge tolerance for a straight edge projected onto a planar support.
 *
 * STEP faceted loops can be slightly nonplanar. Edge validation measures the
 * difference between the 3D line and its planar pcurve and retains `maxDistance * 1.00001`.
 * plane projection normalizes the projected 2D direction while retaining the 3D arc-length range;
 * a tilted line therefore also has a tangential endpoint discrepancy. Edge validation checks its 23-point
 * parameter lattice, retaining the floating-point maximum. Shape bounding box expansion keeps this tolerance
 * for POLY_LOOPs.
 *
 * @param {object} edge Straight topological edge.
 * @param {object} surface Planar support descriptor.
 * @param {{workingLengthScale?: number, polylineCurveForward?: boolean}} [options={}] Curve placement and direction.
 * @returns {number} Projection tolerance in source units, or zero for unsupported geometry.
 */
export function resolvePlanarLineEdgeBoundingGap(edge, surface, options = {}) {
    if (edge?.curveType !== 'LINE' || surface?.type !== 'plane') {
        return 0
    }
    const scale = Math.max(Math.abs(Number(options.workingLengthScale) || 1), 1e-12)
    const previous = PlanarToleranceCache.readTransferredTolerance(edge, surface, options, scale, true)
    if (previous !== null) {
        return previous
    }
    const workingSurface = { ...surface, origin: surface.origin.map((component) => component * scale) }
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (curve?.type === 'line') {
        // STEP edge transfer retains the supplied 3D line independently of its
        // topological vertices. Only POLY_LOOP transfer constructs a new chord.
        const settings = { ...options, lengthUnitScale: scale }
        const pcurve = PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(curve, surface, settings)
        if (!pcurve) {
            return 0
        }
        const transfer = transferParametricEdge(edge, settings, curve)
        const tolerance = measurePlanarLineTolerance(transfer.curve, workingSurface, pcurve, transfer.range[0], transfer.range[1]) / scale
        if (pcurve.type === 'line' && transfer.range.every(Number.isFinite)) {
            PlanarToleranceCache.retainTransferredTolerance(edge, surface, options, scale, tolerance, true)
        }
        return tolerance
    }
    const curveForward = options.polylineCurveForward ?? edge.curveMatchesEdgeOrientation
    const sourceEndpoints = curveForward === false ? [edge.end, edge.start] : [edge.start, edge.end]
    if (sourceEndpoints.some((point) => !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite))) {
        return 0
    }
    const endpoints = sourceEndpoints.map((point) => point.map((component) => component * scale))
    const projectedUvs = endpoints.map((point) => projectPlanarPoint(workingSurface, point))
    const delta = endpoints[0].map((component, axis) => endpoints[1][axis] - component)
    const length = Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
    const uvDelta = projectedUvs[0].map((component, axis) => projectedUvs[1][axis] - component)
    const projectedLength = Math.sqrt(uvDelta[0] * uvDelta[0] + uvDelta[1] * uvDelta[1])
    if (!(projectedLength > 0)) {
        return 0
    }
    const direction = delta.map((component) => component / length)
    const pcurveDirection = uvDelta.map((component) => component / projectedLength)
    const line = { origin: endpoints[0], direction }
    const pcurve = { origin: projectedUvs[0], direction: pcurveDirection }
    return measurePlanarLineTolerance(line, workingSurface, pcurve, 0, length) / scale
}

/**
 * Projects a point using the plane's working transform and its operation order.
 *
 * Placement assignment rotates the negated plane origin into the translation before transforming
 * the point. Subtracting the origin first changes validation gaps at working-unit precision.
 * @param {object} surface Working planar frame.
 * @param {number[]} point Working point.
 * @returns {number[]} Plane parameters.
 * @private
 */
function projectPlanarPoint(surface, point) {
    return [surface.xAxis, surface.yAxis].map((axis) => {
        const translation = -surface.origin[0] * axis[0] - surface.origin[1] * axis[1] - surface.origin[2] * axis[2]
        return axis[0] * point[0] + axis[1] * point[1] + axis[2] * point[2] + translation
    })
}
