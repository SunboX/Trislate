import { InverseTrigonometry } from '../surfaces/analytic/numeric/inverse-trigonometry.mjs'

/**
 * Resolves missing seam repair's companion pole for a retained degenerate latitude.
 * Face repair uses phi=acos(-R/r), then selects phi or PI+phi from wire validation's
 * signed U winding. This range belongs to the repaired supporting face too.
 * @param {object} face Transferred face before missing-seam composition.
 * @param {object} surface Source torus.
 * @returns {object|null} Repaired rectangle and original latitude, or unsupported repair.
 */
export function resolveSpindlePeriodicDomain(face, surface) {
    if (face.spindlePeriodicDomain) {
        return face.spindlePeriodicDomain
    }
    if (!(surface.majorRadius < surface.minorRadius)) {
        return null
    }
    const edges = face.bounds.flatMap((bound) => bound.edges)
    if (!edges.length || edges.some((edge) => !edge.degeneratePeriodicPcurve)) {
        return null
    }
    const first = edges[0].degeneratePeriodicPcurve
    const startV = first.origin[1]
    if (edges.some((edge) => edge.degeneratePeriodicPcurve.origin[1] !== startV)) {
        return null
    }
    const delta = edges.reduce((sum, edge) => {
        const pcurve = edge.degeneratePeriodicPcurve
        return sum + pcurve.direction[0] * (pcurve.domain[1] - pcurve.domain[0]) * (edge.curveMatchesEdgeOrientation === false ? -1 : 1)
    }, 0)
    if (Math.abs(Math.abs(delta) - 2 * Math.PI) >= 0.1 * 2 * Math.PI) {
        return null
    }
    const mode = Math.sign(delta) * (face.sameSense === false ? -1 : 1) * (face.bounds[0].sameSense === false ? -1 : 1)
    const phi = InverseTrigonometry.acos(-surface.majorRadius / surface.minorRadius)
    const endV = mode > 0 ? Math.PI + phi : phi
    const cut = first.origin[0]
    // Wire midpoint calculation bounds the repaired wire, then
    // Patch face construction moves its pcurves into the nearest periodic patch.
    const period = 2 * Math.PI
    const middle = 0.5 * (Math.min(startV, endV) + Math.max(startV, endV))
    const difference = middle - period / 2
    const vShift =
        Math.abs(difference) <= period / 2 ? 0 : (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    return {
        cut, startV, endV, vShift,
        uMin: cut, uMax: cut + period,
        vMin: Math.min(startV, endV) + vShift,
        vMax: Math.max(startV, endV) + vShift
    }
}
