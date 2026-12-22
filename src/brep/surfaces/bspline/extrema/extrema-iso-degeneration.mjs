import { CachedSurfaceEvaluation } from '../evaluation/surface-evaluation-cache.mjs'

/**
 * Chooses the sample count for singular boundary isocurves.
 * The solver raises an axis to 300 samples when either of its boundary isos has
 * maximum first-derivative magnitude at most 1e-9 in transferred working units.
 * @param {object} surface Working B-spline surface adaptor.
 * @param {number[][]} bounds Extended extrema bounds.
 * @param {number} ordinaryCount Ordinary point-to-surface extrema sampling count.
 * @returns {number[]} U/V sample counts.
 */
export function resolveExtremaIsoSampleCounts(surface, bounds, ordinaryCount) {
    return [0, 1].map((axis) => (bounds[axis].some((parameter) => isDegenerateIso(surface, axis, parameter)) ? 300 : ordinaryCount))
}

// Shared read-only options of the unclamped adaptor first derivative samples; the evaluator only reads them.
const UNCLAMPED = Object.freeze({ clampUv: false })

/**
 * Samples the opposite natural parameter interval as degenerate isocurve test does.
 * The fixed parameter can lie outside the natural bounds after extrema extension.
 * Each first derivative sample is written into packed storage owned by this call; only its tangent is read.
 * @param {object} surface Working B-spline surface.
 * @param {0|1} fixedAxis Fixed iso parameter axis.
 * @param {number} fixedValue Extended boundary coordinate.
 * @returns {boolean} Whether the solver identifies the iso as degenerate.
 * @private
 */
function isDegenerateIso(surface, fixedAxis, fixedValue) {
    const domain = fixedAxis === 0 ? surface.vDomain : surface.uDomain
    // Infinite parameter test compares against half of infinity cutoff.
    if (!domain.every((value) => Math.abs(value) < 1e100)) {
        return true
    }
    const step = (domain[1] - domain[0]) / 10
    if (step < 1e-9) {
        return false
    }
    const uv = [0.5, 0.5]
    const state = new Float64Array(18)
    // The packed tangent along the sampled axis: tangentV at 6 for a fixed U, tangentU at 3 otherwise.
    const tangentOffset = fixedAxis === 0 ? 6 : 3
    let maximum = 0
    for (let parameter = domain[0]; parameter <= domain[1]; parameter += step) {
        uv[0] = fixedAxis === 0 ? fixedValue : parameter
        uv[1] = fixedAxis === 0 ? parameter : fixedValue
        if (!CachedSurfaceEvaluation.evaluateCachedDerivativeStateInto(surface, uv, 1, UNCLAMPED, state)) {
            // The owning evaluator returns null at the same UV, and reading its tangent fails as before.
            const owned = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, 1, UNCLAMPED)
            const derivative = fixedAxis === 0 ? owned.tangentV : owned.tangentU
            state[tangentOffset] = derivative[0]
            state[tangentOffset + 1] = derivative[1]
            state[tangentOffset + 2] = derivative[2]
        }
        const x = state[tangentOffset]
        const y = state[tangentOffset + 1]
        const z = state[tangentOffset + 2]
        maximum = Math.max(maximum, Math.sqrt(x * x + y * y + z * z))
    }
    return maximum <= 1e-9
}
