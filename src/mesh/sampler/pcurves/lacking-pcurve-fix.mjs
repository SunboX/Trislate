import { BsplineRevolution } from '../../../brep/surfaces/bspline/adaptors/revolution-evaluation.mjs'
import { WirePcurveSupport } from './wire-support.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'

/**
 * Selects wire gap repair's solution with the default disabled topology-modification mode.
 *
 * Bending is tested first against the edge tolerances and transfer precision. A short parameter
 * segment that collapses within the shared vertex tolerance instead needs a degenerate edge.
 * Merely joining its two UV endpoints loses a piece of the classifier boundary.
 *
 * @param {object} surface Owning analytic or B-spline surface.
 * @param {object} state Incident samples, tolerances and candidate-bending deviations.
 * @param {object} [settings={}] Working-unit context.
 * @returns {{operation: 'bend'|'increase'|'degenerated'|'none', increaseTolerance?: number, vertexTolerance?: number}} Repair and tolerance.
 */
export function selectLackingPcurveFix(surface, state, settings = {}) {
    const { previous, current, tolerance, increaseTolerance, precision, maximumTolerance, bendTolerances, edgeTolerances } = state
    // Closed seam edges cannot be bent by pcurve endpoint adjustment.
    const canBend = Array.isArray(bendTolerances) && Array.isArray(edgeTolerances)
    /**
     * Tests both available bend candidates against a common limit.
     * @param {number} limit Limit used by the operation.
     * @returns {boolean} Whether the input meets the bend within condition.
     */
    const canBendWithin = (limit) => canBend && bendTolerances.every((value) => value < limit)
    if (
        canBend &&
        (bendTolerances.every((value, index) => value < edgeTolerances[index]) ||
            (increaseTolerance < precision && canBendWithin(increaseTolerance)))
    ) {
        return { operation: 'bend' }
    }
    if (increaseTolerance < precision) {
        return { operation: 'increase', increaseTolerance }
    }
    // Degeneracy test checks both 3D collapse and the ratio of
    // parameter-space distance to the surface's global derivative bound.
    const isDegenerated = WirePcurveSupport.isPcurveSegmentDegenerated(surface, previous.uv, current.uv, 2 * tolerance, settings)
    if (increaseTolerance < maximumTolerance && !isDegenerated) {
        return canBendWithin(increaseTolerance) ? { operation: 'bend' } : { operation: 'increase', increaseTolerance }
    }
    const uv = previous.uv.map((value, axis) => (value + current.uv[axis]) * 0.5)
    const first = state.previousVertex ?? previous.position
    const last = state.currentVertex ?? current.position
    const workingSurface = settings.workingRevolutionSurface
    // Surface point evaluation uses surface point evaluation, including extrapolation just beyond a meridian end.
    // Wire gap repair compares that working point against vertex position, independently of either 3D curve endpoint.
    const computedRevolution = workingSurface?.basisCurve?.type === 'bspline_curve'
    const scale = computedRevolution ? Number(settings.lengthUnitScale) || 1 : 1
    const middle = computedRevolution
        ? BsplineRevolution.evaluateParametricPosition(workingSurface, uv)
        : WirePcurveSupport.evaluatePcurvePoint(surface, uv, settings)
    const firstPoint = computedRevolution ? WorkingPoint.read(first, scale) ?? first.map((value) => value * scale) : first
    const lastPoint = computedRevolution ? WorkingPoint.read(last, scale) ?? last.map((value) => value * scale) : last
    const vertexMiddle = firstPoint.map((value, axis) => (value + lastPoint[axis]) * 0.5)
    const midpointDeviation = distance(vertexMiddle, middle)
    if (midpointDeviation <= tolerance * scale) {
        return { operation: 'degenerated' }
    }
    if (midpointDeviation <= maximumTolerance * scale) {
        return { operation: 'degenerated', increaseTolerance: midpointDeviation / scale, vertexTolerance: (1.001 * midpointDeviation) / scale }
    }
    return { operation: 'none' }
}

/**
 * Measures a point distance using 3D distance's squared-sum order.
 * @param {number[]} first First point.
 * @param {number[]} last Last point.
 * @returns {number} Distance between points.
 * @private
 */
function distance(first, last) {
    return Math.sqrt(first.reduce((sum, value, axis) => sum + (value - last[axis]) ** 2, 0))
}
