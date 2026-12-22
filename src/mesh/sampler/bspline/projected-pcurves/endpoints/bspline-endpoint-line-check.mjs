import { CachedSurfaceEvaluation } from '../../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineProjectionResolution } from '../../../../../brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { isBsplineSurfaceC0 } from '../../../../../brep/surfaces/bspline/domain/surface-continuity.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../../../brep/surfaces/bspline/adaptors/working-surface.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'

/**
 * Shared options for evaluating unclamped first derivatives on regular B-spline surfaces.
 * @type {Readonly<{clampUv: boolean, derivativeOrder: 1}>}
 */
const UNCLAMPED_D1_OPTIONS = Object.freeze({ clampUv: false, derivativeOrder: 1 })

/**
 * Shared options for evaluating unclamped surface points when a normal is singular.
 * @type {Readonly<{clampUv: boolean, derivativeOrder: 0}>}
 */
const UNCLAMPED_D0_OPTIONS = Object.freeze({ clampUv: false, derivativeOrder: 0 })

/**
 * Tests an endpoint chord on a B-spline surface in working units. On C1 supports,
 * compute first derivatives and normalize the surface normal before measuring the
 * distance to its line. For a singular normal, restart with point distances.
 * This fallback also handles C0 surfaces and excludes the last lattice point.
 * @param {object} surface Read-only B-spline support in document units.
 * @param {number[]} startUv Stored first endpoint parameters.
 * @param {number[]} endUv Stored last endpoint parameters.
 * @param {{parameter:number, point:number[]}[]} samples Evaluated increasing 3D curve lattice.
 * @param {{lengthUnitScale?:number, modelPrecision?:number}} [settings={}] Working scale and projection precision.
 * @returns {{accepted:boolean, isRegular:boolean, maximumNormalLineDistance:number, maximumPointDeviation:number}}
 *     Decision and visited-point diagnostics in document units.
 */
export function checkBsplineEndpointLineSamples(surface, startUv, endUv, samples, settings = {}) {
    const rejected = { accepted: false, isRegular: false, maximumNormalLineDistance: Infinity, maximumPointDeviation: Infinity }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    let working = resolveOrderedWorkingBsplineSurface(surface, scale)
    // The surface constructor records global rationality for each axis.
    // A weight array alone does not make the support rational.
    if (working.weights && !BsplineProjectionResolution.isSurfaceAxisRational(working, 0) && !BsplineProjectionResolution.isSurfaceAxisRational(working, 1)) {
        working = { ...working, weights: null }
    }
    const lattice =
        scale === 1
            ? samples
            : samples.map((sample) => ({
                  parameter: sample.parameter,
                  point: WorkingPoint.read(sample.point, scale) ?? sample.point.map((value) => value * scale)
              }))
    const first = lattice[0].parameter,
        span = lattice.at(-1).parameter - first
    const du = (endUv[0] - startUv[0]) / span,
        dv = (endUv[1] - startUv[1]) / span
    let tolerance = (Number(settings?.modelPrecision) || 1e-7) * scale
    if (tolerance * tolerance > 1) {
        tolerance = 1e-7
    }
    let toleranceSquared = Math.max(tolerance * tolerance, 1e-14)
    let isRegular = !isBsplineSurfaceC0(working)
    let maximumNormalLineDistance = 0,
        maximumPointDeviation = 0
    // One UV pair per call: the local evaluator reads both coordinates before returning and never retains the array.
    const uv = [0, 0]
    if (isRegular) {
        for (const sample of lattice) {
            const t = sample.parameter - first
            uv[0] = startUv[0] + du * t
            uv[1] = startUv[1] + dv * t
            const state = CachedSurfaceEvaluation.evaluateLocalDerivativeState(working, uv, UNCLAMPED_D1_OPTIONS)
            if (!state) {
                return rejected
            }
            const point = state.point,
                a = state.tangentU,
                b = state.tangentV
            const ox = sample.point[0] - point[0],
                oy = sample.point[1] - point[1],
                oz = sample.point[2] - point[2]
            maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(ox * ox + oy * oy + oz * oz) / scale)
            const nx = a[1] * b[2] - a[2] * b[1],
                ny = a[2] * b[0] - a[0] * b[2],
                nz = a[0] * b[1] - a[1] * b[0]
            const squared = nx * nx + ny * ny + nz * nz
            if (squared < 1e-14) {
                isRegular = false
                break
            }
            const length = Math.sqrt(squared),
                dx = nx / length,
                dy = ny / length,
                dz = nz / length
            const cx = oy * dz - oz * dy,
                cy = oz * dx - ox * dz,
                cz = ox * dy - oy * dx
            const distance = Math.sqrt(cx * cx + cy * cy + cz * cz)
            maximumNormalLineDistance = Math.max(maximumNormalLineDistance, distance / scale)
            if (distance > tolerance) {
                return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
            }
        }
    }
    if (!isRegular) {
        let firstDistance = 0
        for (let index = 0; index < lattice.length - 1; index++) {
            const sample = lattice[index],
                t = sample.parameter - first
            // The first point evaluation uses the stored endpoint directly, including signed zeros.
            if (index !== 0) {
                uv[0] = startUv[0] + du * t
                uv[1] = startUv[1] + dv * t
            }
            const state = CachedSurfaceEvaluation.evaluateLocalDerivativeState(working, index === 0 ? startUv : uv, UNCLAMPED_D0_OPTIONS)
            if (!state) {
                return rejected
            }
            const point = state.point
            const ox = sample.point[0] - point[0],
                oy = sample.point[1] - point[1],
                oz = sample.point[2] - point[2]
            const squared = ox * ox + oy * oy + oz * oz
            maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(squared) / scale)
            if (index === 0) {
                firstDistance = squared
                toleranceSquared = Math.max(toleranceSquared, toleranceSquared * 2 * firstDistance)
            } else if (Math.abs(firstDistance - squared) > toleranceSquared) {
                return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
            }
        }
    }
    return { accepted: true, isRegular, maximumNormalLineDistance, maximumPointDeviation }
}
