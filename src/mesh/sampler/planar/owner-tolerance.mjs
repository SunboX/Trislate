import { PlanarAnalyticPcurve } from '../../../brep/planar/geometry/analytic-pcurve.mjs'
import { PlanarToleranceCache } from './transferred-tolerances.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { PlanarGeometry } from './geometry-utils.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { buildPlanarBsplinePcurve } from '../../../brep/planar/geometry/bspline-pcurve.mjs'
import { measurePlanarLineTolerance } from './line-tolerance.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameter-validation.mjs'

/**
 * Validates the generated planar pcurve after shared intersection range repairs.
 * The importer discards supplied planar pcurves, but their generated replacements can
 * still deviate from nonplanar 3D curve. Shared parameterization raises edge and vertex tolerances.
 * @param {object} edge Transferred physical edge occurrence.
 * @param {object} surface Plane support in document units.
 * @param {object} options Transfer units and read precision.
 * @returns {number|null} Retained tolerance in document units.
 */
export function resolvePlanarOwnerTolerance(edge, surface, options) {
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const previous = PlanarToleranceCache.readTransferredTolerance(edge, surface, options, scale)
    if (previous !== null) {
        return previous
    }
    const transfer = transferParametricEdge(edge, { ...options, lengthUnitScale: scale })
    if (!transfer.curve || !transfer.range.every(Number.isFinite)) {
        return null
    }
    const plane = { ...surface, origin: surface.origin.map((value) => value * scale) }
    if (transfer.curve.type === 'bspline_curve') {
        const retained = Math.max(1e-7, (edge.healedEdgeTolerance ?? 0) * scale)
        const tolerance = measurePlanarBsplineTolerance(transfer.curve, plane, transfer.range, retained) / scale
        PlanarToleranceCache.retainTransferredTolerance(edge, surface, options, scale, tolerance, false)
        return tolerance
    }
    const projected = PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(transfer.sourceCurve, surface, { lengthUnitScale: scale }, { adaptorBounds: transfer.range })
    if (!projected) {
        return null
    }
    let tolerance
    if (transfer.curve.type === 'line' && projected.type === 'line') {
        tolerance = measurePlanarLineTolerance(transfer.curve, plane, projected, transfer.range[0], transfer.range[1])
    }
    // The general evaluator also distinguishes invalid coordinates from a finite
    // point pair whose squared distance overflows.
    if (!Number.isFinite(tolerance)) {
        tolerance = measureSharedParameterPcurveTolerance(transfer.curve, plane, projected, {
            domain: transfer.range,
            ...(projected.evaluateUv ? { evaluateUv: projected.evaluateUv } : {})
        })
    }
    if (tolerance === null) {
        return null
    }
    const result = tolerance / scale
    PlanarToleranceCache.retainTransferredTolerance(edge, surface, options, scale, result, projected.type === 'line')
    return result
}

/**
 * Checks the 23 common plane pcurve samples used by edge repair and edge parameter alignment.
 * The former reads 3D curve evaluator's polynomial cache, the latter the B-spline curve itself.
 * Their point evaluation arithmetic differs even on the same interval. Both passes update their
 * running squared distances with an ordered comparison.
 * @param {object} curve Transferred spline in working units.
 * @param {object} plane Transferred plane frame.
 * @param {number[]} range Retained edge interval.
 * @param {number} retained Working-unit edge tolerance before the two checks.
 * @returns {number} Working-unit edge tolerance contributed by this owner.
 */
function measurePlanarBsplineTolerance(curve, plane, range, retained) {
    const projected = buildPlanarBsplinePcurve(curve, plane, { adaptorBounds: range })
    let adaptorMaximum = 0
    let directMaximum = 0
    for (let index = 0; index <= 22; index++) {
        const parameter = ((22 - index) * range[0] + index * range[1]) / 22
        const lifted = AnalyticGeometry.evaluateSurfacePosition(plane, projected.evaluateUv(parameter))
        const adaptor = PlanarGeometry.squaredDistance3D(BsplineCurve.evaluateAdaptorPoint(curve, parameter, range), lifted)
        if (adaptor > adaptorMaximum) {
            adaptorMaximum = adaptor
        }
        const direct = PlanarGeometry.squaredDistance3D(BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false }), lifted)
        if (direct > directMaximum) {
            directMaximum = direct
        }
    }
    const adaptorTolerance = Math.sqrt(adaptorMaximum) * 1.00001
    const previous = Math.max(retained, adaptorTolerance)
    return directMaximum > previous * previous ? 1.00005 * Math.sqrt(directMaximum) : adaptorTolerance
}
