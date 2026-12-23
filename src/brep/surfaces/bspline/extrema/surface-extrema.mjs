import { CachedSurfaceEvaluation } from '../evaluation/surface-evaluation-cache.mjs'
import { StepMeshingScope } from '../../../transfer/step-meshing-scope.mjs'
import { BsplineSurfaceBasisCache } from '../evaluation/surface-evaluation-basis-cache.mjs'
import { SurfaceExtremaGrid } from './extrema-grid.mjs'
import { ExtremaFunctionSetRoot } from './extrema-function-set-root.mjs'
import { BsplineCurveGrid, fillBsplineSurfaceGrid } from '../evaluation/surface-grid-evaluation.mjs'
import { ExtrusionIsoProjection } from '../../analytic/adaptors/swept-surfaces.mjs'
import {
    BsplineRevolution,
    copyDerivativeState,
    evaluateBsplineSurfaceAdaptorDerivativeState,
    evaluateBsplineSurfaceAdaptorDerivativeStateInto,
    evaluateBsplineExtrusionAdaptorPoint,
    evaluateBsplineExtrusionAdaptorDerivativeState
} from '../adaptors/surface-adaptor.mjs'
import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { BsplineSurface } from '../evaluation/surface-evaluation.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { resolveExtremaWorkspace } from './extrema-workspace-cache.mjs'
import { evaluateEllipseDerivatives } from '../../analytic/conics.mjs'
import { resolveBsplineSurfaceEvaluationContext } from '../evaluation/surface-evaluation-context.mjs'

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

/** Builds B-spline extrema searches and retains their solutions. */
export class BsplineSurfaceExtrema {
    static #EXTREMA_SAMPLE_COUNT = 44
    static #EXTRUSION_EXTREMA_SAMPLE_COUNT = 32
    static #PARAMETER_COINCIDENCE_TOLERANCE = 1e-9
    // Shared read-only options of the unclamped adaptor evaluations; evaluators only read them.
    static #UNCLAMPED = Object.freeze({ clampUv: false })

    /**
     * Projects a point with the gradient-grid point-to-surface distance extrema path for B-spline surfaces.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point Point in the surface's working length unit.
     * @param {{bounds?: number[][]}} [options={}] extrema bounds, including any resolution extension.
     * @returns {{uv: number[], distance: number, solutions: {uv: number[], distance: number}[]}|null} Closest extremum and all distinct minimum roots.
     */
    static projectPointToBsplineSurfaceExtrema(surface, point, options = {}) {
        if (surface?.type !== 'bspline_surface') {
            return null
        }

        const bounds = options?.bounds ?? [surface.uDomain, surface.vDomain]
        const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
        const owner = StepMeshingScope.surfacePolynomialState(surface)
        const vDomain = surface.vDomain
        // Initialize the grid once per set of bounds. The first constant-U degeneracy probe evaluates
        // the tangent only for a finite V interval and a sufficiently large step.
        const buildsFromFirstIso = owner && surfaceContext && !options?.evaluationContext && Number.isFinite(bounds[0][0]) &&
            vDomain.every((value) => Math.abs(value) < 1e100) && (vDomain[1] - vDomain[0]) / 10 >= 1e-9
        /**
         * Applies surface distance search initialization and surface extrema grid sampling for an uninitialized support.
         * @returns {number[][]} Ordered U and V axes in parameter space.
         */
        const build = () => {
            const counts = resolveExtremaIsoSampleCounts(surface, bounds, BsplineSurfaceExtrema.#EXTREMA_SAMPLE_COUNT)
            const uParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters(
                BsplineSurfaceExtrema.resolveExtremaAxisKnots(surface.uKnots, surface.uKnotVector, surface.uDegree, surface.uPeriodic),
                surface.uDegree,
                bounds[0],
                counts[0]
            )
            const vParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters(
                BsplineSurfaceExtrema.resolveExtremaAxisKnots(surface.vKnots, surface.vKnotVector, surface.vDegree, surface.vPeriodic),
                surface.vDegree,
                bounds[1],
                counts[1]
            )
            return [uParameters, vParameters]
        }
        const [uParameters, vParameters] = buildsFromFirstIso
            ? surfaceContext.resolveExtremaParameters(
                  owner, bounds, BsplineSurfaceBasisCache.resolveEvaluationUv(surface, [bounds[0][0], vDomain[0]], false), build
              )
            : build()
        if (uParameters.length < 2 || vParameters.length < 2) {
            return null
        }

        return BsplineSurfaceExtrema.projectPointToSurfaceExtrema(surface, point, bounds, uParameters, vParameters, surfaceContext)
    }

    /**
     * Projects one point through the distance extrema on an extrusion fallback for B-spline-based extrusions.
     *
     * distance extrema on an extrusion delegates non-analytic basis curves to a 32-by-32 surface distance search grid.
     * The U grid follows the basis-curve knots while V stays uniform across the restricted surface
     * bounds. Retaining the two-parameter root solve is observable at generated-pcurve endpoints;
     * analytically eliminating V rounds those roots differently.
     *
     * @param {object} surface Linear-extrusion surface descriptor in working units.
     * @param {number[]} point Point in the same working length unit.
     * @param {{bounds?: number[][], precision?: number}} [options={}] Restricted and resolution-extended extrema bounds.
     * @returns {{uv: number[], distance: number, solutions: {uv: number[], distance: number}[]}|null} Closest extremum and all distinct minimum roots.
     */
    static projectPointToLinearExtrusionExtrema(surface, point, options = {}) {
        if (surface?.type === 'linear_extrusion' && ['circle', 'ellipse'].includes(surface.basisCurve?.type)) {
            return ExtrusionIsoProjection.projectExtremum(surface, point)
        }
        if (surface?.type !== 'linear_extrusion' || surface?.basisCurve?.type !== 'bspline_curve') {
            return null
        }

        const bounds = options?.bounds ?? BsplineSurfaceExtrema.#resolveLinearExtrusionExtremaBounds(surface, options?.precision)
        const uParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters(
            BsplineSurfaceExtrema.resolveExtremaAxisKnots(
                surface.basisCurve.knots,
                surface.basisCurve.knotVector,
                surface.basisCurve.degree,
                surface.basisCurve.periodic
            ),
            surface.basisCurve.degree,
            bounds[0],
            BsplineSurfaceExtrema.#EXTRUSION_EXTREMA_SAMPLE_COUNT
        )
        const vParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters([], 0, bounds[1], BsplineSurfaceExtrema.#EXTRUSION_EXTREMA_SAMPLE_COUNT)
        if (uParameters.length < 2 || vParameters.length < 2) {
            return null
        }

        return BsplineSurfaceExtrema.projectPointToSurfaceExtrema(surface, point, bounds, uParameters, vParameters, null)
    }

    /**
     * Applies Newton surface projection from one cached extrusion UV.
     *
     * Generated pcurves share a projection cache across adjacent edges. A cache hit does not restart
     * the global extrema search: The algorithm performs this second derivative Newton update from the cached UV, preserving the
     * few-ULP corner differences subsequently observed by normalized 2D connector lines.
     *
     * @param {object} surface Linear-extrusion surface descriptor in working units.
     * @param {number[]} point Target point in working units.
     * @param {number[]} seedUv Cached surface UV.
     * @param {{precision?: number}} [options={}] Projection precision.
     * @returns {number[]|null} Converged UV, or `null` when the Newton guard rejects the solve.
     */
    static refinePointToLinearExtrusionFromSeed(surface, point, seedUv, options = {}) {
        if (
            surface?.type !== 'linear_extrusion' ||
            !['bspline_curve', 'circle', 'ellipse'].includes(surface?.basisCurve?.type) ||
            !Array.isArray(seedUv) ||
            seedUv.length < 2
        ) {
            return null
        }

        // Newton surface projection accepts a nonnegative precision without a parameter floor.
        const requestedPrecision = Number(options?.precision)
        const precision = Number.isFinite(requestedPrecision) && requestedPrecision >= 0 ? requestedPrecision : 1e-7
        const basis = surface.basisCurve
        // The extrusion inherits the natural parameter range of the basis curve.
        // Circle descriptors do not carry a domain; circle parameter limits are 0 and 2*pi.
        // A seed-sized fallback would reject the first valid Newton step on a curved trim.
        const uDomain = basis.domain ?? (['circle', 'ellipse'].includes(basis.type) ? [0, 2 * Math.PI] : [seedUv[0], seedUv[0]])
        // Curve parameter resolution supplies the same U tolerance for all extrusion bases.
        const uResolution =
            basis.type === 'ellipse'
                ? precision / basis.majorRadius
                : basis.type === 'circle'
                  ? basis.radius > precision / 2
                      ? 2 * Math.asin(precision / (2 * basis.radius))
                      : 2 * Math.PI
                  : BsplineSurfaceExtrema.resolveBsplineCurveResolution(basis, precision)
        const bounds = [
            [uDomain[0] - uResolution, uDomain[1] + uResolution],
            // Analytic extrusion adaptors retain infinity cutoff through Newton surface projection.
            // The bounded B-spline extrema projector uses its restricted search interval.
            [-2e100, 2e100]
        ]
        return BsplineSurfaceExtrema.refinePointToSurfaceFromSeed(surface, point, seedUv, bounds, options)
    }

    /**
     * Refines a projection using second derivatives and caller-supplied parameter bounds.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number[]} seedUv Seed UV used by the operation.
     * @param {unknown[][]} bounds Bounds used by the operation.
     * @param {{ precision?: number }} [options={}] Optional overrides for this operation.
     * @returns {null|number[]} Value produced by the current operation.
     */
    static refinePointToSurfaceFromSeed(surface, point, seedUv, bounds, options = {}) {
        let uv = seedUv.slice(0, 2)
        const firstResidual = Vector3.subtract(point, BsplineSurfaceExtrema.#evaluateSurfaceNewtonPoint(surface, uv))
        const firstResidualSquared = Vector3.dot(firstResidual, firstResidual)

        for (let iteration = 0; iteration < 25; iteration += 1) {
            const state = BsplineSurfaceExtrema.#evaluateExtremaDerivativeState(surface, uv)
            const tangentUSquared = Vector3.dot(state.tangentU, state.tangentU)
            const tangentVSquared = Vector3.dot(state.tangentV, state.tangentV)
            const normal = Vector3.cross(state.tangentU, state.tangentV)
            const normalSquared = Vector3.dot(normal, normal)
            // Surface analysis uses positive infinity test (half of 2e100).
            if (normalSquared < 1e-10 || normalSquared >= 1e100) {
                return null
            }

            const residual = Vector3.subtract(point, BsplineSurfaceExtrema.#evaluateSurfaceNewtonPoint(surface, uv))
            const residualSecondU = Vector3.dot(residual, state.secondU)
            const residualSecondV = Vector3.dot(residual, state.secondV)
            const residualCrossDerivative = Vector3.dot(residual, state.crossDerivative)
            const tangentDot = Vector3.dot(state.tangentU, state.tangentV)
            const discriminant =
                -normalSquared +
                tangentVSquared * residualSecondU +
                tangentUSquared * residualSecondV -
                2 * residualCrossDerivative * tangentDot +
                residualCrossDerivative * residualCrossDerivative -
                residualSecondU * residualSecondV
            if (Math.abs(discriminant) < 1e-10) {
                return null
            }

            const inverseDiscriminant = 1 / discriminant
            const normalCrossV = Vector3.cross(normal, state.tangentV)
            const uCrossNormal = Vector3.cross(state.tangentU, normal)
            const deltaU =
                Vector3.dot(
                    residual,
                    normalCrossV.map(
                        (component, axis) => component + state.tangentU[axis] * residualSecondV - state.tangentV[axis] * residualCrossDerivative
                    )
                ) * inverseDiscriminant
            const deltaV =
                Vector3.dot(
                    residual,
                    uCrossNormal.map(
                        (component, axis) => component + state.tangentV[axis] * residualSecondU - state.tangentU[axis] * residualCrossDerivative
                    )
                ) * inverseDiscriminant
            options.debugSteps?.push({
                iteration,
                uv: uv.slice(),
                point: state.point,
                residual,
                tangentU: state.tangentU,
                tangentV: state.tangentV,
                secondU: state.secondU,
                discriminant,
                deltaU,
                deltaV
            })
            uv = [uv[0] + deltaU, uv[1] + deltaV]
            if (uv[0] < bounds[0][0] || uv[0] > bounds[0][1] || uv[1] < bounds[1][0] || uv[1] > bounds[1][1]) {
                return null
            }

            const resolution = Math.max(1e-12, (uv[0] + uv[1]) * 1e-15)
            if (Math.abs(deltaU) + Math.abs(deltaV) > resolution) {
                continue
            }

            const residualSquared = Vector3.dot(residual, residual)
            if (residualSquared > firstResidualSquared) {
                return null
            }
            const residualNormal = Vector3.dot(residual, normal)
            if (residualSquared - (residualNormal * residualNormal) / normalSquared > 1e-14) {
                return null
            }
            // Newton surface projection status 2 requires projection from the previous UV to check the current isos
            // even when the caller's allowed step already exceeds the measured gap.
            if (options.newtonResult) {
                options.newtonResult.checkIso = normalSquared < 0.01 * tangentUSquared * tangentVSquared
            }
            return uv
        }

        return null
    }

    /**
     * Converts a spatial tolerance into a B-spline parameter tolerance.
     *
     * The solver derives a conservative parameter tolerance from the largest adjacent-pole derivative
     * bound. Rational curves additionally compare every relevant neighboring pole against the two
     * weighted derivative poles. Preserving the statement order is observable in the extrema bounds
     * and therefore in the final converged endpoint UV.
     *
     * @param {object} curve B-spline curve descriptor in working units.
     * @param {number} tolerance3d Requested 3D tolerance.
     * @returns {number} Parameter resolution.
     */
    static resolveBsplineCurveResolution(curve, tolerance3d) {
        const controlPoints = curve?.controlPoints ?? []
        const knotVector = curve?.knotVector ?? []
        const degree = Math.max(Number(curve?.degree) || 0, 0)
        const sourcePoleCount = controlPoints.length
        const calculationPoleCount = knotVector.length - degree - 1
        if (degree < 1 || sourcePoleCount < 2 || calculationPoleCount < 2) {
            return 0
        }

        const weights = Array.isArray(curve?.weights) && curve.weights.length === sourcePoleCount ? curve.weights : null
        let minimumWeight = Infinity
        if (weights) {
            for (const weight of weights) {
                minimumWeight = Math.min(minimumWeight, weight)
            }
            if (!(minimumWeight > 0)) {
                return 0
            }
        }

        let maximumDerivative = 0
        for (let poleIndex = 1; poleIndex < calculationPoleCount; poleIndex += 1) {
            const currentIndex = poleIndex % sourcePoleCount
            const previousIndex = (poleIndex - 1) % sourcePoleCount
            const knotDelta = knotVector[poleIndex + degree] - knotVector[poleIndex]
            if (!Number.isFinite(knotDelta) || knotDelta === 0) {
                continue
            }
            const inverseKnotDelta = 1 / knotDelta

            if (!weights) {
                let value = 0
                for (let component = 0; component < 3; component += 1) {
                    let factor = controlPoints[currentIndex][component] - controlPoints[previousIndex][component]
                    if (factor < 0) {
                        factor = -factor
                    }
                    value += factor
                }
                value *= inverseKnotDelta
                if (maximumDerivative < value) {
                    maximumDerivative = value
                }
                continue
            }

            const lower = Math.max(poleIndex - degree - 1, 0)
            const upper = Math.min(poleIndex + 2 * degree + 1, calculationPoleCount)
            const currentWeight = weights[currentIndex]
            const previousWeight = weights[previousIndex]
            for (let candidateIndex = lower; candidateIndex < upper; candidateIndex += 1) {
                const candidatePoint = controlPoints[candidateIndex % sourcePoleCount]
                let value = 0
                for (let component = 0; component < 3; component += 1) {
                    let factor =
                        (candidatePoint[component] - controlPoints[currentIndex][component]) * currentWeight -
                        (candidatePoint[component] - controlPoints[previousIndex][component]) * previousWeight
                    if (factor < 0) {
                        factor = -factor
                    }
                    value += factor
                }
                value *= inverseKnotDelta
                if (maximumDerivative < value) {
                    maximumDerivative = value
                }
            }
        }

        if (weights) {
            maximumDerivative /= minimumWeight
        }
        maximumDerivative *= degree
        // Cache the parameter resolution at unit tolerance and multiply the
        // requested tolerance by that reciprocal. The minimum positive normal double exceeds the
        // smallest subnormal value represented by Number.MIN_VALUE.
        const reciprocal = 1 / (maximumDerivative > 2.2250738585072014e-308 ? maximumDerivative : 2.2250738585072014e-308)
        return Math.max(Number(tolerance3d) || 0, 0) * reciprocal
    }

    /**
     * Runs the shared extrema grid, seed selection, and root refinement.
     *
     * @param {object} surface Supported surface descriptor.
     * @param {number[]} point Projection target.
     * @param {number[][]} bounds U/V extrema bounds.
     * @param {number[]} uParameters U grid.
     * @param {number[]} vParameters V grid.
     * @param {object|null} surfaceContext Active B-spline surface evaluation entry.
     * @param {(function(number[]): number[])|null} [evaluateProbe=null] Independent adaptor point evaluation evaluator for target-dependent grid probes.
     * @returns {{uv: number[], distance: number, solutions: {uv: number[], distance: number}[]}|null} Closest extremum.
     * @internal
     */
    static projectPointToSurfaceExtrema(surface, point, bounds, uParameters, vParameters, surfaceContext, evaluateProbe = null) {
        const trace = typeof process !== 'undefined' && process.env.DEBUG_EXTREMA === '1'
        const gridContext = {
            /**
             * Retains exact storage while each surface scope keeps its usual local fast path.
             * @param {unknown} uValues U values used by the operation.
             * @param {unknown} vValues V values used by the operation.
             * @param {unknown} build Build used by the operation.
             * @returns {unknown} Value produced by the current extrema lattice.
             */
            resolveExtremaLattice(uValues, vValues, build) {
                /**
                 * Resolves the requested value for the current calculation.
                 * @returns {unknown} Value produced by the current operation.
                 */
                const resolve = () => resolveExtremaWorkspace(surface, uValues, vValues, build)
                return surfaceContext?.resolveExtremaLattice(uValues, vValues, resolve) ?? resolve()
            }
        }
        // Surface sampling grid construction uses surface grid evaluator. Its spline evaluator
        // chooses direct point evaluation for a singleton span block and cached point evaluation for larger ones;
        // an individual point callback cannot determine that whole-grid choice.
        const seeds = SurfaceExtremaGrid.collectSeeds(
            surface,
            point,
            uParameters,
            vParameters,
            gridContext,
            (uv) => BsplineSurfaceExtrema.#evaluateExtremaGridSurfacePoint(surface, uv),
            evaluateProbe ?? ((uv) => BsplineSurfaceExtrema.#evaluateExtremaSurfacePoint(surface, uv)),
            surface.type === 'linear_extrusion' || surface.type === 'surface_of_revolution',
            trace,
            surface.type === 'linear_extrusion' && surface.basisCurve.type === 'bspline_curve'
                ? (uValues, vValues) => BsplineCurveGrid.evaluateBsplineExtrusionGrid(surface, uValues, vValues)
                : surface.type === 'surface_of_revolution'
                  ? (uValues, vValues) => BsplineCurveGrid.evaluateBsplineRevolutionGrid(surface, uValues, vValues)
                  : null,
            // A B-spline support writes its block straight into the packed workspace.
            surface.type === 'bspline_surface'
                ? (uValues, vValues, data, stride, offset) => fillBsplineSurfaceGrid(surface, uValues, vValues, data, stride, offset)
                : null,
            // The default B-spline probe is the cached adaptor point evaluation; its packed form reads the slot's UV
            // and writes the point behind it. A caller-supplied probe keeps its own evaluation.
            evaluateProbe === null && surface.type === 'bspline_surface'
                ? (data, offset) => {
                      const options = BsplineSurfaceExtrema.#UNCLAMPED
                      return CachedSurfaceEvaluation.evaluateCachedPointInto(surface, data, offset, options, data, offset + 2)
                  }
                : null
        )
        const solutions = []
        if (typeof process !== 'undefined' && process.env.DEBUG_EXTREMA === '1') {
            console.log(
                'TRACE_EXTREMA_SEEDS',
                JSON.stringify({
                    uParameters,
                    vParameters,
                    seedCount: seeds.length,
                    seeds: seeds.map(({ u, v, type, uIndex, vIndex, distance, debugEdges }) => ({
                        u,
                        v,
                        type,
                        uIndex,
                        vIndex,
                        distance,
                        debugEdges
                    }))
                })
            )
        }
        const rawStoredParameters = []
        // Point-to-surface extrema search retains one surface orthogonality function across all solution search calls for this target. Its last
        // evaluated UV and point are copied into projection-owned storage; `hasState` marks the first.
        const stateUv = new Float64Array(2)
        const statePoint = new Float64Array(3)
        let hasState = false
        // Packed adaptor state and the system storage handed to the root solver. The solver reads
        // `residual` and `jacobian` only until its next `values` call, which rewrites all of them.
        const derivatives = new Float64Array(18)
        const system = { residual: [0.5, 0.5], jacobian: [[0.5, 0.5], [0.5, 0.5]], delta: null }
        /**
         * Retains the last adaptor evaluation of surface orthogonality function.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {void} Copies the UV and the evaluated point of `derivatives`.
         */
        function retain(uv) {
            stateUv[0] = uv[0]
            stateUv[1] = uv[1]
            statePoint[0] = derivatives[0]
            statePoint[1] = derivatives[1]
            statePoint[2] = derivatives[2]
            hasState = true
        }
        /**
         * Evaluates the surface orthogonality residual and Jacobian with the same retained state.
         * @param {number[]} uv Surface parameters [u, v] in the support surface’s UV parameter space.
         * @returns {{ residual: number[], jacobian: number[][], delta: null }} Projection-owned system without a solved step.
         */
        function values(uv) {
            // Compute the search direction separately from the residual and Jacobian.
            BsplineSurfaceExtrema.#evaluateExtremaDerivativeStateInto(surface, uv, 2, derivatives)
            retain(uv)
            BsplineSurfaceExtrema.#writeExtremaSystem(derivatives, point, system.residual, system.jacobian)
            return system
        }
        const rootOptions = {
            /**
             * Evaluates surface orthogonality residual with its separate adaptor first derivative path.
             * @param {number[]} uv Point in the support surface’s UV parameter space.
             * @returns {number[]} Newly owned pair of normal-distance residuals.
             */
            value(uv) {
                BsplineSurfaceExtrema.#evaluateExtremaDerivativeStateInto(surface, uv, 1, derivatives)
                retain(uv)
                // Vector3.subtract(point of state, target), then Vector3.dot with each tangent.
                const offsetX = derivatives[0] - point[0]
                const offsetY = derivatives[1] - point[1]
                const offsetZ = derivatives[2] - point[2]
                return [
                    offsetX * derivatives[3] + offsetY * derivatives[4] + offsetZ * derivatives[5],
                    offsetX * derivatives[6] + offsetY * derivatives[7] + offsetZ * derivatives[8]
                ]
            },
            /**
             * Stores the last function state, independently of solver success.
             * @returns {void}
             */
            onStateNumber() {
                if (!hasState) {
                    return
                }
                const stateU = stateUv[0]
                const stateV = stateUv[1]
                for (const old of rawStoredParameters) {
                    const du = old[0] - stateU
                    const dv = old[1] - stateV
                    if (du * du + dv * dv <= BsplineSurfaceExtrema.#PARAMETER_COINCIDENCE_TOLERANCE * BsplineSurfaceExtrema.#PARAMETER_COINCIDENCE_TOLERANCE) {
                        return
                    }
                }
                const rawUv = [stateU, stateV]
                rawStoredParameters.push(rawUv)
                solutions.push({
                    uv: BsplineSurfaceExtrema.#normalizeExtremaPeriodicSolution(surface, rawUv, bounds),
                    distance: GeometryMath.pointDistanceSquared(point, statePoint)
                })
            }
        }
        for (const seed of seeds) {
            const uv = ExtremaFunctionSetRoot.solveExtremaFunctionSetRoot([seed.u, seed.v], bounds, values, rootOptions)
            if (trace) {
                console.log('TRACE_EXTREMA_ROOT', JSON.stringify({ seed: [seed.u, seed.v], uv }))
            }
        }

        if (solutions.length === 0) {
            return null
        }

        let best = solutions[0]
        for (let index = 1; index < solutions.length; index += 1) {
            if (best.distance > solutions[index].distance) {
                best = solutions[index]
            }
        }
        return {
            uv: best.uv.slice(),
            distance: best.distance,
            solutions
        }
    }

    /**
     * Writes the surface orthogonality residual and Jacobian residual and Jacobian of one packed second derivative state. Each dot
     * product adds its X, Y and Z terms in this order, as in dot product.
     * @param {import('../evaluation/types.mjs').PackedDerivativeState} state Packed adaptor second derivative state.
     * @param {number[]} point Fixed 3D point.
     * @param {number[]} residual Two-component destination for the normal-distance residuals.
     * @param {number[][]} jacobian Two-by-two destination, row by row.
     * @returns {void}
     */
    static #writeExtremaSystem(state, point, residual, jacobian) {
        const offsetX = state[0] - point[0]
        const offsetY = state[1] - point[1]
        const offsetZ = state[2] - point[2]
        const tangentUX = state[3]
        const tangentUY = state[4]
        const tangentUZ = state[5]
        const tangentVX = state[6]
        const tangentVY = state[7]
        const tangentVZ = state[8]
        residual[0] = offsetX * tangentUX + offsetY * tangentUY + offsetZ * tangentUZ
        residual[1] = offsetX * tangentVX + offsetY * tangentVY + offsetZ * tangentVZ
        // Each entry adds the tangent dot product to the offset's dot product with one second partial.
        const tangentUU = tangentUX * tangentUX + tangentUY * tangentUY + tangentUZ * tangentUZ
        const tangentVU = tangentVX * tangentUX + tangentVY * tangentUY + tangentVZ * tangentUZ
        const tangentVV = tangentVX * tangentVX + tangentVY * tangentVY + tangentVZ * tangentVZ
        const a11 = tangentUU + (offsetX * state[9] + offsetY * state[10] + offsetZ * state[11])
        const a12 = tangentVU + (offsetX * state[12] + offsetY * state[13] + offsetZ * state[14])
        const a22 = tangentVV + (offsetX * state[15] + offsetY * state[16] + offsetZ * state[17])
        jacobian[0][0] = a11
        jacobian[0][1] = a12
        jacobian[1][0] = a12
        jacobian[1][1] = a22
    }

    /**
     * Returns the compact knots read by surface grid sampling.
     * Periodic flat storage contains auxiliary wings which are not compact knots.
     * Flat-only descriptors derive their principal interval from degree and flat storage,
     * independently of any later trim bounds.
     * @param {number[]|undefined} compact Explicit compact knots.
     * @param {number[]} flat Expanded knot sequence.
     * @param {number} degree Axis degree.
     * @param {boolean} periodic Whether the axis is periodic.
     * @returns {number[]} Read-only knot sequence for sampling the parameter axis.
     */
    static resolveExtremaAxisKnots(compact, flat, degree, periodic) {
        return compact?.length >= 2 ? compact : periodic ? flat.slice(degree, flat.length - degree) : flat
    }

    /**
     * Builds the parameter lattice selected by surface grid sampling.
     *
     * @param {number[]} expandedKnots Expanded knot sequence.
     * @param {number} degree Surface degree on the axis.
     * @param {number[]} domain Surface parameter bounds.
     * @param {number} sampleCount Default uniform sample count.
     * @returns {number[]} Ordered axis parameters.
     * @internal
     */
    static buildExtremaAxisParameters(expandedKnots, degree, domain, sampleCount) {
        const uniqueKnots = []
        for (const knot of expandedKnots ?? []) {
            if (uniqueKnots.length === 0 || uniqueKnots[uniqueKnots.length - 1] !== knot) {
                uniqueKnots.push(knot)
            }
        }

        const [minimum, maximum] = domain
        const knotParameters = [minimum]
        let previousParameter = minimum
        for (
            let knotIndex = 0;
            knotIndex + 1 < uniqueKnots.length && uniqueKnots[knotIndex] < maximum - BsplineSurfaceExtrema.#PARAMETER_COINCIDENCE_TOLERANCE;
            knotIndex += 1
        ) {
            if (uniqueKnots[knotIndex + 1] < minimum + BsplineSurfaceExtrema.#PARAMETER_COINCIDENCE_TOLERANCE) {
                continue
            }
            const step = (uniqueKnots[knotIndex + 1] - uniqueKnots[knotIndex]) / Math.max(degree, 2)
            for (let stepIndex = 1; stepIndex <= degree; stepIndex += 1) {
                const parameter = uniqueKnots[knotIndex] + stepIndex * step
                if (parameter > maximum - BsplineSurfaceExtrema.#PARAMETER_COINCIDENCE_TOLERANCE) {
                    break
                }
                if (parameter > previousParameter + BsplineSurfaceExtrema.#PARAMETER_COINCIDENCE_TOLERANCE) {
                    knotParameters.push(parameter)
                    previousParameter = parameter
                }
            }
        }
        knotParameters.push(maximum)
        if (knotParameters.length >= sampleCount) {
            return knotParameters
        }

        const range = maximum - minimum
        const inset = range / sampleCount / 100
        const step = (range - inset) / (sampleCount - 1)
        const parameters = new Array(sampleCount)
        let parameter = minimum + inset / 2
        for (let index = 0; index < sampleCount; index += 1) {
            parameters[index] = parameter
            parameter += step
        }
        return parameters
    }

    /**
     * Evaluates surface points for Newton residuals. The second-order evaluation
     * supplies derivatives only; the residual separately uses adaptor point evaluation.
     * @param {object} surface Support.
     * @param {number[]} uv Surface parameters.
     * @returns {number[]} Adaptor point evaluation point.
     */
    static #evaluateSurfaceNewtonPoint(surface, uv) {
        if (surface.type === 'bspline_surface') {
            return CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, BsplineSurfaceExtrema.#UNCLAMPED)
        }
        if (surface.type === 'surface_of_revolution') {
            return BsplineRevolution.evaluateParametricPosition(surface, uv)
        }
        return BsplineSurfaceExtrema.#evaluateExtremaSurfacePoint(surface, uv)
    }

    /**
     * Applies the bounds extension prepared by point-to-surface projection.
     *
     * An untrimmed extrusion has an infinite V range, which shape healing restricts to `[-1000, 1000]`.
     * It then extends each open axis by the smaller of five percent of the restricted range and the
     * adaptor parameter resolution. For a unit direction, V resolution equals the 3D precision.
     *
     * @param {object} surface Linear-extrusion surface in working units.
     * @param {number} [precision=1e-7] Requested 3D projection precision.
     * @returns {number[][]} Resolution-extended U/V extrema bounds.
     * @private
     */
    static #resolveLinearExtrusionExtremaBounds(surface, precision = 1e-7) {
        const curve = surface.basisCurve
        const uDomain = curve?.domain ?? [0, 0]
        const projectionPrecision = Number.isFinite(Number(precision)) && Number(precision) > 0 ? Number(precision) : 1e-7
        const uResolution = BsplineSurfaceExtrema.resolveBsplineCurveResolution(curve, projectionPrecision)
        const uDelta = BsplineSurfaceExtrema.#isBsplineCurveClosed(curve) ? 0 : Math.min(Math.abs(uDomain[1] - uDomain[0]) / 20, uResolution)
        const vDomain = [-1000, 1000]
        const vDelta = Math.min((vDomain[1] - vDomain[0]) / 20, projectionPrecision)
        return [
            [uDomain[0] - uDelta, uDomain[1] + uDelta],
            [vDomain[0] - vDelta, vDomain[1] + vDelta]
        ]
    }

    /**
     * Applies B-spline closure test for the extrusion basis.
     *
     * @param {object} curve B-spline curve descriptor.
     * @returns {boolean} Whether the solver suppresses U-bound extension.
     * @private
     */
    static #isBsplineCurveClosed(curve) {
        if (curve?.periodic === true) {
            return true
        }
        const domain = curve?.domain
        if (!Array.isArray(domain) || domain.length < 2) {
            return false
        }
        const first = BsplineCurve.evaluateDerivatives(curve, domain[0], 0)[0]
        const last = BsplineCurve.evaluateDerivatives(curve, domain[1], 0)[0]
        return GeometryMath.pointDistanceSquared(first, last) <= Number.EPSILON
    }

    /**
     * Evaluates one lattice point using the polynomial selected for its grid block.
     *
     * Extrema constructs its seed lattice with B-spline surface grid evaluation.
     * That grid calls local surface polynomial evaluation, whose no-derivative Horner replay has a distinct
     * floating-point order from the later second derivative evaluations used by the root solver.
     *
     * @param {object} surface Supported surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @returns {number[]} Grid-evaluation point.
     * @private
     */
    static #evaluateExtremaGridSurfacePoint(surface, uv) {
        if (surface.type === 'surface_of_revolution') {
            return BsplineRevolution.evaluateParametricPosition(surface, uv)
        }
        return (
            CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, BsplineSurfaceExtrema.#UNCLAMPED) ??
            BsplineSurfaceExtrema.#evaluateExtremaSurfacePoint(surface, uv)
        )
    }

    /**
     * Evaluates the adaptor second derivative branch used by extrema roots.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {number} [derivativeOrder=2] Derivative order used by the operation.
     * @returns {object} Complete second derivative state.
     * @private
     */
    static #evaluateExtremaDerivativeState(surface, uv, derivativeOrder = 2) {
        if (surface.type === 'surface_of_revolution') {
            return BsplineRevolution.evaluateOrderedDerivativeState(surface, uv, derivativeOrder)
        }
        if (surface?.type === 'linear_extrusion' && surface.basisCurve.type === 'bspline_curve') {
            return evaluateBsplineExtrusionAdaptorDerivativeState(surface, uv, derivativeOrder)
        }
        if (surface?.type === 'linear_extrusion') {
            const derivatives = ['circle', 'ellipse'].includes(surface.basisCurve.type)
                ? evaluateEllipseDerivatives(surface.basisCurve, uv[0])
                : BsplineCurve.evaluateDerivatives(surface.basisCurve, uv[0], derivativeOrder, {
                      clampParameter: false,
                      adaptorBounds: surface.basisCurve.domain
                  })
            const point = [
                derivatives[0][0] + uv[1] * surface.extrusionVector[0],
                derivatives[0][1] + uv[1] * surface.extrusionVector[1],
                derivatives[0][2] + uv[1] * surface.extrusionVector[2]
            ]
            return {
                point,
                tangentU: derivatives[1],
                tangentV: surface.extrusionVector.slice(),
                secondU: derivatives[2],
                secondV: [0, 0, 0],
                crossDerivative: [0, 0, 0]
            }
        }

        return (
            evaluateBsplineSurfaceAdaptorDerivativeState(surface, uv, derivativeOrder) ??
            BsplineSurface.evaluateDerivativeState(surface, uv, derivativeOrder, BsplineSurfaceExtrema.#UNCLAMPED)
        )
    }

    /**
     * Writes {@link BsplineSurfaceExtrema.#evaluateExtremaDerivativeState} into packed storage.
     * A B-spline support uses the packed adaptor evaluation, and the direct basis state only when the
     * cache cannot evaluate it. Other supports copy their owned state.
     * @param {object} surface Supported surface descriptor.
     * @param {number[]} uv Surface parameters, read before anything is written.
     * @param {number} derivativeOrder Derivative order used by the operation.
     * @param {import('../evaluation/types.mjs').PackedDerivativeState} out Destination for the state.
     * @returns {void}
     */
    static #evaluateExtremaDerivativeStateInto(surface, uv, derivativeOrder, out) {
        if (surface.type === 'surface_of_revolution' || surface?.type === 'linear_extrusion') {
            copyDerivativeState(BsplineSurfaceExtrema.#evaluateExtremaDerivativeState(surface, uv, derivativeOrder), out)
            return
        }
        if (!evaluateBsplineSurfaceAdaptorDerivativeStateInto(surface, uv, derivativeOrder, out)) {
            copyDerivativeState(BsplineSurface.evaluateDerivativeState(surface, uv, derivativeOrder, BsplineSurfaceExtrema.#UNCLAMPED), out)
        }
    }

    /**
     * Evaluates a supported surface with the operation order used by its adaptor.
     *
     * @param {object} surface Supported surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @returns {number[]|null} Surface point, or `null` when evaluation is unavailable.
     * @private
     */
    static #evaluateExtremaSurfacePoint(surface, uv) {
        if (surface.type === 'linear_extrusion' && surface.basisCurve.type === 'bspline_curve') {
            return evaluateBsplineExtrusionAdaptorPoint(surface, uv)
        }
        if (surface.type === 'bspline_surface') {
            return CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, BsplineSurfaceExtrema.#UNCLAMPED)
        }
        if (surface.type === 'surface_of_revolution') {
            return BsplineRevolution.evaluateParametricPosition(surface, uv)
        }

        return BsplineSurfaceExtrema.#evaluateExtremaDerivativeState(surface, uv).point
    }

    /**
     * Applies surface extremum acceptance periodic parameter normalization.
     *
     * The generic extrema solver retains distinct roots on both sides of a periodic seam. The public
     * wrapper then maps each parameter into the requested interval without recomputing the already
     * stored surface point or square distance, so equivalent seam roots can remain observably
     * distinct and compete by their last-bit distance.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Raw extrema root parameters.
     * @param {number[][]} bounds Requested extrema bounds.
     * @returns {number[]} Public extrema parameters.
     * @private
     */
    static #normalizeExtremaPeriodicSolution(surface, uv, bounds) {
        const normalized = uv.slice(0, 2)
        const periodic = [surface?.uPeriodic === true, surface?.vPeriodic === true]
        const domains = [surface?.uDomain, surface?.vDomain]
        const parameterTolerance = BsplineSurfaceExtrema.#PARAMETER_COINCIDENCE_TOLERANCE

        for (let axis = 0; axis < 2; axis += 1) {
            if (!periodic[axis]) {
                continue
            }
            const period = Number(domains[axis]?.[1]) - Number(domains[axis]?.[0])
            if (!Number.isFinite(period) || period <= Number.EPSILON * Math.abs(bounds[axis][0] + period)) {
                continue
            }
            normalized[axis] = Math.max(bounds[axis][0], normalized[axis] + period * Math.ceil((bounds[axis][0] - normalized[axis]) / period))
            if (normalized[axis] > bounds[axis][1] + parameterTolerance) {
                normalized[axis] -= period
            }
            if (normalized[axis] < bounds[axis][0] - parameterTolerance) {
                normalized[axis] += period
            }
        }
        return normalized
    }
}
