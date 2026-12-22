import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AnalyticCurveTessellation } from '../../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { PeriodicReplacementRange } from '../../periodic/replacement-range.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'

const TAU = Math.PI * 2
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Moves an already transferred circle parameter to the period containing the target.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number} target Target used by the operation.
 * @returns {number} Value.
 */
function alignParameter(parameter, target) {
    return parameter + TAU * Math.round((target - parameter) / TAU)
}

/**
 * Reads the shell assembly cut vertex created on the original support, before periodic placement.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {unknown} source Source used by the operation.
 * @param {object} shared Input shared supplying `seamVertices`.
 * @returns {unknown} Value produced by the current operation.
 */
function physicalEndpoint(parameter, source, shared) {
    for (const [cut, point] of shared?.seamVertices ?? []) {
        if (Math.abs(alignParameter(parameter, cut) - cut) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
            return point
        }
    }
    const { edge, curve, domain } = source
    const forward = edge.curveMatchesEdgeOrientation !== false
    if (Math.abs(alignParameter(parameter, domain[0]) - domain[0]) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
        return forward ? edge.start : edge.end
    }
    if (Math.abs(alignParameter(parameter, domain[1]) - domain[1]) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
        return forward ? edge.end : edge.start
    }
    return AnalyticGeometry.evaluateCirclePoint(curve, parameter)
}

/**
 * Expands later owner splits inside a toroidal circle occurrence after wire assignment to surface patches.
 * Each child copies the parent's placed pcurve and retains its own increasing 3D curve range.
 * @param {object[]} part Source endpoints, placed pcurve and the parent's physical domain.
 * @param {object} settings Curve budget and unit scale.
 * @param {object|null} shared All earlier and later owner cut vertices for this circle.
 * @returns {object[][]} Individual polygons, before the source occurrence orientation is applied.
 */
export function sampleSplitToroidalCircle(part, settings, shared) {
    const { source, pcurve, meshDomain } = part
    const [first, last] = meshDomain
    const midpoint = 0.5 * (first + last)
    const interior = (shared?.cuts ?? []).map((cut) => alignParameter(cut, midpoint)).filter((cut) =>
        cut > first + PARAMETRIC_COINCIDENCE_TOLERANCE && cut < last - PARAMETRIC_COINCIDENCE_TOLERANCE
    ).sort((a, b) => a - b)
    const limits = [first, ...interior, last]
    return limits.slice(1).map((end, index) => {
        const start = limits[index]
        const copied = interior.length ? PeriodicReplacementRange.copyPeriodicPcurveRange(pcurve, meshDomain, [start, end], TAU) : { domain: meshDomain, pcurve }
        const [from, to] = copied.domain
        const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(source.curve.radius, to - from, settings)
        const startPoint = physicalEndpoint(start, source, shared)
        const endPoint = physicalEndpoint(end, source, shared)
        const points = AnalyticCurveTessellation.sampleCircleWithCount(
            source.curve,
            WorkingPoint.copy(startPoint, startPoint.slice()),
            count,
            false,
            WorkingPoint.copy(endPoint, endPoint.slice()),
            to - from,
            count,
            from,
            to,
            Number(settings.lengthUnitScale) || 1
        )
        const step = (to - from) / count
        let next = from
        return points.map((position, index) => {
            const parameter = index === count ? to : next
            next += step
            return { position, parameter, uv: TorusPcurveWire.evaluatePcurve(copied.pcurve, parameter) }
        })
    })
}
