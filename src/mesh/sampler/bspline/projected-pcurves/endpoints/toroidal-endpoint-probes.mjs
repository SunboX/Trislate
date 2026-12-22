import { TorusChordCache } from '../../../torus/chord-cache.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../../../brep/surfaces/analytic/vector-utils.mjs'

const SQUARE_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7

/**
 * Squares the working tolerance. Values above one reset to the same binary64
 * product that supplies the lower bound for small tolerances.
 * @param {number} precision Projection precision in working units.
 * @returns {number} Initial squared distance for the strict endpoint-cache test.
 */
export function projectedLineSquareTolerance(precision) {
    const squared = precision * precision
    return squared > 1 ? SQUARE_COINCIDENCE_TOLERANCE : Math.max(squared, SQUARE_COINCIDENCE_TOLERANCE)
}

/**
 * Projects both toroidal endpoints before the two interior probes.
 * Pcurve construction retains the last cache hit among all four probes as the saved
 * periodic coordinate. A near-end interior probe can replace an endpoint hit.
 * @param {object} curve Transferred supporting curve.
 * @param {object} surface Transferred toroidal support.
 * @param {number[]} parameters First, second, penultimate and last parameters.
 * @param {object} options Working precision and preceding 3D curve/UV endpoint cache.
 * @returns {{probes: number[][], savedIndex: number, savedUv: number[]|null}} Raw projections and the saved cache point.
 */
export function projectToroidalEndpointProbes(curve, surface, parameters, options = {}) {
    const probes = new Array(4)
    const precision = Number(options.modelPrecision) || 1e-7
    let toleranceSquared = projectedLineSquareTolerance(precision)
    let savedIndex = -1
    let savedUv = null
    for (const index of [0, 3, 1, 2]) {
        const point =
            curve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(curve, parameters[index])
                : CurveGeometry.evaluatePoint(curve, parameters[index])
        TorusChordCache.recordProbe(point, toleranceSquared, index)
        const cached = options.endpointProjectionCache?.find((entry) => {
            const x = entry.point[0] - point[0]
            const y = entry.point[1] - point[1]
            const z = entry.point[2] - point[2]
            return x * x + y * y + z * z < toleranceSquared
        })
        const seed =
            cached?.uv ?? (index === 0 ? options.endpointProjectionSeeds?.[0] : index === 3 ? options.endpointProjectionSeeds?.[1] : null)
        if (seed) {
            savedIndex = index
            savedUv = seed
        }
        // Analytic projection from the previous UV returns the canonical torus projection. The
        // cache selects the later periodic window without translating this UV.
        probes[index] = AnalyticGeometry.projectToSurface(surface, point)
        const projected = AnalyticGeometry.evaluateSurface(surface, probes[index]).position
        const x = projected[0] - point[0]
        const y = projected[1] - point[1]
        const z = projected[2] - point[2]
        const gap = Math.sqrt(x * x + y * y + z * z)
        // Widen the cache search after each projection using its squared distance.
        toleranceSquared = Math.max(toleranceSquared, gap * gap)
    }
    return { probes, savedIndex, savedUv }
}
