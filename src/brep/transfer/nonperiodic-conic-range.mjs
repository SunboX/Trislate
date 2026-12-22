import { TransferredEdgeRange } from './transferred-edge-parameter-range.mjs'
import { projectNonperiodicConicParameter } from '../surfaces/analytic/conics/nonperiodic-conic-projection.mjs'

/**
 * Resolves the STEP-transferred hyperbola or parabola trim in source parameter units.
 *
 * STEP edge transfer projects both vertices after transferring geometry into
 * the document unit. Parabola parameters carry length units; hyperbola parameters do not.
 * An interval already retained by topology healing takes precedence over moved vertices.
 *
 * @param {object} edge Oriented source edge.
 * @param {object} curve Nonperiodic conic descriptor.
 * @param {number} [workingScale=1] Document units per source unit.
 * @param {number} [precision=1e-7] Projection precision in document units.
 * @returns {number[]} Trim in topological traversal order and source parameter units.
 */
export function resolveStepNonperiodicConicRange(edge, curve, workingScale = 1, precision = 1e-7) {
    const parameterScale = curve.type === 'parabola' ? workingScale : 1
    return resolveStepNonperiodicConicWorkingRange(edge, curve, workingScale, precision).map((value) => value / parameterScale)
}

/**
 * Retains STEP edge transfer's projected interval on the transferred parameter lattice.
 * The solver stores length-valued parabola parameters directly; converting them into
 * source units and back can change both endpoints and every subsequent midpoint.
 * @param {object} edge Oriented source edge.
 * @param {object} curve Nonperiodic conic descriptor.
 * @param {number} [workingScale=1] Document units per source unit.
 * @param {number} [precision=1e-7] Document projection precision.
 * @returns {number[]} Working interval in topological traversal order.
 */
export function resolveStepNonperiodicConicWorkingRange(edge, curve, workingScale = 1, precision = 1e-7) {
    const working = TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, workingScale)
    if (working) {
        return working
    }
    const parabola = curve.type === 'parabola'
    const parameterScale = parabola ? workingScale : 1
    const retained = TransferredEdgeRange.resolveEdgeParameterRange(edge)
    if (retained) {
        return retained.map((value) => value * parameterScale)
    }
    const workingCurve = {
        ...curve,
        origin: curve.origin.map((value) => value * workingScale),
        ...(parabola
            ? { focalLength: curve.focalLength * workingScale }
            : { majorRadius: curve.majorRadius * workingScale, minorRadius: curve.minorRadius * workingScale })
    }
    return [edge.start, edge.end].map((point) =>
        projectNonperiodicConicParameter(
            workingCurve,
            point.map((value) => value * workingScale),
            precision
        )
    )
}
