import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { EllipseExtrema } from '../../../brep/surfaces/analytic/conics/ellipse-extrema.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { CircularCurveParameters } from '../../../brep/curves/circular-point-parameter.mjs'

const UV_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Resolves the increasing basis-curve domain behind one oriented periodic edge occurrence.
 *
 * @param {object} edge Topological edge descriptor.
 * @param {object} curve Circle or ellipse descriptor.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working length scale and source-unit transfer precision.
 * @returns {number[]|null} Increasing basis-curve domain.
 * @private
 */
export function resolvePeriodicAnalyticEdgeDomain(edge, curve, settings) {
    const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
    if (retainedRange) {
        return retainedRange
    }
    const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
    const precision = curve?.type === 'circle' ? (Number(settings?.modelPrecision) || 1e-3 / scale) * scale : 0
    const reversed = edge?.curveMatchesEdgeOrientation === false
    const firstPoint = reversed ? edge.end : edge?.start
    const lastPoint = reversed ? edge.start : edge?.end
    const state = StepMeshingScope.getUnobservedGeometryState(curve)
    const previous = state?.periodicEdgeDomain
    // STEP edge transfer binds the physical edge and its increasing
    // Analytic curve evaluation interval once. The interval survives an occurrence reversal. A
    // Topology replacement vertex replacement, new transfer factor or precision can change it.
    if (
        previous && previous.scale === scale && previous.precision === precision &&
        sameVertex(previous.start, firstPoint) && sameVertex(previous.end, lastPoint)
    ) {
        return [previous.first, previous.last]
    }
    let first = resolveTransferredAnalyticPointParameter(curve, firstPoint, scale, precision)
    let last = resolveTransferredAnalyticPointParameter(curve, lastPoint, scale, precision)
    if (!Number.isFinite(first) || !Number.isFinite(last)) {
        return null
    }
    if (first >= last) {
        // Periodic interval adjustment retains a positive interval for a full seam.
        const period = Math.PI * 2
        first -= Math.floor(first / period) * period
        if (period - first < UV_COINCIDENCE_TOLERANCE) {
            first -= period
        }
        last -= Math.floor((last - first) / period) * period
        if (last - first < UV_COINCIDENCE_TOLERANCE) {
            last += period
        }
    }
    if (state && firstPoint.length === 3 && lastPoint.length === 3) {
        state.periodicEdgeDomain = { scale, precision, start: firstPoint.slice(), end: lastPoint.slice(), first, last }
    }
    return [first, last]
}

/**
 * Checks the coordinates that generated a previously transferred curve interval.
 * @param {number[]} saved Coordinates retained in the private transfer scope.
 * @param {number[]|undefined} point Current oriented vertex in document coordinates.
 * @returns {boolean} Whether all three coordinates agree, including the sign of zero.
 */
function sameVertex(saved, point) {
    if (!Array.isArray(point) || point.length !== 3) {
        return false
    }
    for (let axis = 0; axis < 3; axis += 1) {
        const stored = saved[axis]
        const current = point[axis]
        // SameValue spelled as comparisons, so the coordinates stay unboxed instead of becoming heap numbers
        // for an Object.is() call: strictly equal values differ only as +0 and -0, whose reciprocals have
        // opposite signs, and unequal values agree only when both are NaN.
        if (stored === current) {
            if (stored === 0 && 1 / stored !== 1 / current) {
                return false
            }
        } else if (stored === stored || current === current) {
            return false
        }
    }
    return true
}

/**
 * Resolves one transferred analytic-curve endpoint parameter with surface projection arithmetic.
 *
 * STEP circle bounds are established by point-to-curve projection, whose analytic path first
 * translates the scaled vertex into the circle plane and then calls signed angle about a reference direction. That
 * operation order is measurably different from directly taking `atan2` after an algebraically
 * equivalent projection. Ellipses use analytic point-to-curve distance extrema's analytical/quartic root path.
 *
 * @param {object} curve Circle or ellipse descriptor in source units.
 * @param {number[]} point Source-unit endpoint.
 * @param {number} scale STEP source-to-working length scale.
 * @param {number} precision Circle transfer precision in working length units.
 * @returns {number} Transferred basis-curve parameter.
 * @private
 */
function resolveTransferredAnalyticPointParameter(curve, point, scale, precision) {
    if (!Array.isArray(point)) {
        return NaN
    }
    if (curve?.type !== 'circle') {
        const workingCurve = {
            ...curve,
            origin: curve.origin.map((component) => component * scale),
            majorRadius: curve.majorRadius * scale,
            minorRadius: curve.minorRadius * scale
        }
        return EllipseExtrema.resolveEllipseClosestParameter(
            workingCurve,
            point.map((component) => component * scale)
        )
    }

    // Analytic point-to-curve distance extrema converts its fixed working-unit distance tolerance to a radius-dependent
    // angular tolerance. Share the same projection and periodic adjustment as the 3D edge path.
    const workingCurve = {
        ...curve,
        origin: curve.origin.map((component) => component * scale),
        radius: curve.radius * scale
    }
    return CircularCurveParameters.projectTransferParameter(workingCurve, point.map((component) => component * scale), precision)
}
