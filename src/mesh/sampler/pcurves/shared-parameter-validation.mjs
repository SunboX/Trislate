import { ConeRange } from '../bands/conical/cone-range.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { ParameterCorrespondence } from './parameter-alignment/correspondence-distribution.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { evaluateBsplineExtrusionAdaptorPoint } from '../../../brep/surfaces/bspline/adaptors/extrusion-adaptor.mjs'
import { createCylinderCurveOnSurfaceEvaluator } from '../cylinder/curve-on-surface-adaptor.mjs'

const GEOMETRY_CONTROL_SEGMENTS = 22
const GEOMETRY_TOLERANCE_ENLARGEMENT = 1.00001
// Surface point evaluation options for analytic supports. The evaluators only read `clampUv`.
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })
// Station storage for the B-spline curve point, the B-spline pcurve UV and the B-spline support
// point. Each station fills and checks them before the next one; no evaluator retains its UV input,
// and none of them measures another edge, so the loop is never re-entered while they are live.
// Ordinary arrays keep exactly the values a fresh result would hold, numbers or not.
const stationPoint = [0.5, 0.5, 0.5]
const stationUv = [0.5, 0.5]
const stationProjected = [0.5, 0.5, 0.5]

/**
 * Weighted parameter of one approximation error check control station.
 *
 * The measuring loop dispatches over every curve and support family. Keeping the
 * station arithmetic in this small kernel lets it optimize independently of that
 * dispatch, so the intermediate products stay raw doubles instead of heap numbers.
 * @param {number} index Station index from 0 to `GEOMETRY_CONTROL_SEGMENTS`.
 * @param {number} first First parameter of the retained adaptor interval.
 * @param {number} last Last parameter of the retained adaptor interval.
 * @returns {number} `((N - index) * first + index * last) / N` with `N = GEOMETRY_CONTROL_SEGMENTS`.
 */
function controlStationParameter(index, first, last) {
    return ((GEOMETRY_CONTROL_SEGMENTS - index) * first + index * last) / GEOMETRY_CONTROL_SEGMENTS
}

/**
 * Squared distance between the two adaptor points of one control station.
 *
 * Like `controlStationParameter`, this kernel is separate from the dispatching loop
 * so the six coordinate reads and the products stay raw doubles.
 * @param {number[]} point Curve point `[x, y, z]` from the 3D adaptor.
 * @param {number[]} projected Surface point `[x, y, z]` from the curve-on-surface adaptor.
 * @returns {number} `dx * dx + dy * dy + dz * dz` of `point - projected`.
 */
function squaredStationDistance(point, projected) {
    const dx = point[0] - projected[0]
    const dy = point[1] - projected[1]
    const dz = point[2] - projected[2]
    return dx * dx + dy * dy + dz * dz
}

/**
 * Measures a retained same-parameter pcurve against its actual 3D curve.
 *
 * Approximation error check evaluates both adaptors at the same 23
 * weighted parameters, then maximum distance calculation enlarges the largest distance.
 * Nearest surface projection measures another representation and loses stored
 * periodic coefficient shifts. All descriptors must use the same working units.
 * @param {object} curve Transferred 3D curve descriptor.
 * @param {object} surface Transferred supporting surface descriptor.
 * @param {object} pcurve Retained 2D line or B-spline descriptor.
 * @param {{domain?: number[], evaluateUv?: (parameter: number) => number[]}} [options={}] Retained adaptor interval and optional analytic evaluator.
 * @param {object|null} [evaluationContext=null] Independent adaptor supplied only by the private topology producer.
 * @param {{points: Float64Array|null}|null} [reference=null] Private storage for one immutable 3D B-spline, scale and
 * interval. A successful first measurement writes the XYZ stations. Subsequent faces only read them.
 * @returns {number|null} Enlarged working tolerance, or null for invalid evaluations.
 */
export function measureSharedParameterPcurveTolerance(
    curve,
    surface,
    pcurve,
    options = {},
    evaluationContext = null,
    reference = null
) {
    const domain = options.domain ?? pcurve?.domain ?? curve?.domain
    if (!curve || !surface || !pcurve || !Array.isArray(domain) || domain.length !== 2 || !domain.every(Number.isFinite)) {
        return null
    }
    const first = domain[0]
    const last = domain[1]
    // Surface evaluator evaluates an extrusion's basis through its curve adaptor.
    // A retained 2D curve can extend past a nonperiodic knot range at a trim endpoint.
    const computedExtrusion = surface.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve'
    const bsplineSupport = surface.type === 'bspline_surface'
    const previous = reference?.points
    const pending = reference && !previous ? new Float64Array(3 * (GEOMETRY_CONTROL_SEGMENTS + 1)) : null
    const curveAdaptor = !previous && curve.type === 'bspline_curve' ? { ...curve, domain } : curve
    const pcurveAdaptor = pcurve.type === 'bspline_curve' ? { ...pcurve, domain } : pcurve
    /**
     * Evaluates the retained pcurve in the support's parameter space.
     * @param {number} parameter Control station in the bounded adaptor interval.
     * @returns {number[]} UV coordinates at that station.
     */
    const evaluateUv =
        options.evaluateUv ??
        ((parameter) => {
            if (pcurve.type === 'line') {
                // Edge validation consumes this UV at the current station. No mesh node inherits it.
                return StraightPcurve.evaluateSurfaceCurve(pcurve, parameter, false)
            }
            if (pcurveAdaptor.type === 'bspline_curve') {
                // Both coordinates are written at every station, as into a fresh pair.
                BsplineCurve.writeAdaptorUv(pcurveAdaptor, parameter, domain, null, stationUv, 0)
                return stationUv
            }
            return ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurveAdaptor, parameter).slice(0, 2)
        })
    const evaluateAnalyticAdaptor = options.evaluateUv ? null : createCylinderCurveOnSurfaceEvaluator(surface, pcurve)
    // The B-spline support evaluators only read these options, so all 23 stations share one record.
    let bsplineSurfaceOptions = null
    if (bsplineSupport) {
        bsplineSurfaceOptions = evaluationContext ? { clampUv: false, evaluationContext } : UNCLAMPED_SURFACE_VALUE
    }
    let maximumSquaredDistance = 0
    for (let index = 0; index <= GEOMETRY_CONTROL_SEGMENTS; index += 1) {
        const parameter = controlStationParameter(index, first, last)
        // Edge validation reads 3D curve evaluator on every supporting surface.
        // In particular, a rounded control parameter just beyond a periodic
        // trim must wrap on the basis before evaluation, without trim clamping.
        // ParameterCorrespondence.evaluateAdaptorCurvePoint is BsplineCurve.evaluateAdaptorPoint
        // with the copy's domain for a B-spline; its polynomial-cache interior writes the station storage.
        let point
        if (previous) {
            // Only the 3D reference curve is common. The face-local 2D curve and surface still visit every
            // weighted station in order, preserving surface evaluator's active knot spans.
            point = stationPoint
            point[0] = previous[3 * index]
            point[1] = previous[3 * index + 1]
            point[2] = previous[3 * index + 2]
        } else {
            point = curve.type === 'bspline_curve'
                ? BsplineCurve.writeAdaptorPoint(curveAdaptor, parameter, null, null, stationPoint, 0)
                : CurveGeometry.evaluatePoint(curve, parameter)
        }
        const uv = evaluateUv(parameter)
        // Surface point evaluation extrapolates the retained pcurve's UVs.
        // Clamping a small projection residual changes the healed tolerance.
        // A support point that is not an XYZ triple fails the check below like the owning variant's array.
        const projected = evaluateAnalyticAdaptor
            ? evaluateAnalyticAdaptor(parameter)
            : bsplineSupport
              ? CachedSurfaceEvaluation.writeCachedPoint(surface, uv, 0, bsplineSurfaceOptions, stationProjected, 0) === 3
                  ? stationProjected
                  : null
              : computedExtrusion
                ? evaluateBsplineExtrusionAdaptorPoint(surface, uv)
                : surface.type === 'cone'
                  ? ConeRange.evaluatePoint(surface, uv)
                  : AnalyticGeometry.evaluateSurfacePosition(surface, uv, UNCLAMPED_SURFACE_VALUE)
        if (
            point?.length !== 3 ||
            !point.every(Number.isFinite) ||
            !(uv?.length >= 2) ||
            !uv.every(Number.isFinite) ||
            projected?.length !== 3 ||
            !projected.every(Number.isFinite)
        ) {
            return null
        }
        if (pending) {
            pending[3 * index] = point[0]
            pending[3 * index + 1] = point[1]
            pending[3 * index + 2] = point[2]
        }
        maximumSquaredDistance = Math.max(maximumSquaredDistance, squaredStationDistance(point, projected))
    }
    if (pending) {
        reference.points = pending
    }
    return Math.sqrt(maximumSquaredDistance) * GEOMETRY_TOLERANCE_ENLARGEMENT
}
