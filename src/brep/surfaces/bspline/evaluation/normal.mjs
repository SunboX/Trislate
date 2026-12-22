import { CachedSurfaceEvaluation } from './surface-evaluation-cache.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../adaptors/working-surface.mjs'
import { regularNormalFromSurfaceTangents } from '../../analytic/evaluation/regular-surface-normal.mjs'

/**
 * Returns the regular normal accepted by surface normal estimation, or null for its nonzero statuses.
 *
 * Check angular deviation only where the normal is regular. Select the knot side for
 * first-order surface evaluation using machine precision. A strict span search
 * or a cached polynomial can change this result. Singular and quasi-singular
 * second-order estimates cannot trigger an angular link split.
 *
 * @param {object} surface B-spline surface descriptor in source units.
 * @param {number[]} uv Surface parameter pair.
 * @param {number} [workingScale=1] Source-to-working-unit scale.
 * @returns {number[]|null} Regular unit normal, or null when the solver skips the angular test.
 */
export function evaluateBsplineRegularNormal(surface, uv, workingScale = 1) {
    const state = CachedSurfaceEvaluation.evaluateLocalDerivativeState(resolveOrderedWorkingBsplineSurface(surface, workingScale), uv, {
        clampUv: false,
        derivativeOrder: 1
    })
    if (!state) {
        return null
    }
    return regularNormalFromSurfaceTangents(state.tangentU, state.tangentV)
}
