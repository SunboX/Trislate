import { ProjectionGeometry } from '../derivative-state.mjs'
import { BsplinePcurveWalk } from '../projection-walk.mjs'

/**
 * Corrects seam discontinuities of the four endpoint probes on a surface of revolution.
 *
 * The rotation always closes U. A periodic meridian also closes V, for example the complete circle
 * that a bent wire sweeps. V is corrected last, and its result alone decides whether the stored
 * projections have to be computed again.
 *
 * @param {number[][]} probes Four projected UV probes in source-parameter order, corrected in place.
 * @param {object} basisCurve Meridian of the revolution.
 * @param {(number[]|null)[]} [seeds=[]] Cached UV of the first and the last probe.
 * @returns {boolean} Whether the last corrected axis contained a periodic jump.
 */
export function unwrapRevolutionEndpointProbes(probes, basisCurve, seeds = []) {
    const savedIndex = seeds?.[1] ? 3 : seeds?.[0] ? 0 : -1
    const saved = savedIndex < 0 ? [0, 0] : seeds[savedIndex === 3 ? 1 : 0]
    const recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, 0, Math.PI * 2, savedIndex, saved[0])
    const period = ProjectionGeometry.resolveMeridianPeriod(basisCurve)
    return period === null ? recompute : BsplinePcurveWalk.unwrapEndpointProbes(probes, 1, period, savedIndex, saved[1])
}
