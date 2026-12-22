import { CachedSurfaceEvaluation } from '../evaluation/surface-evaluation-cache.mjs'
import { BsplineSurface } from '../evaluation/surface-evaluation.mjs'
import { BsplineIsoProjection } from './surface-iso-curve-projection.mjs'
import { BsplineProjectionResolution } from './surface-projection-resolution.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { copyDerivativeState } from '../adaptors/surface-adaptor-state.mjs'

/** Solves the point-to-surface orthogonality equations on a B-spline using Newton iteration. */
export class BsplineSurfaceNewton {
    // Read-only options allow the iteration to explore the extended parameter domain.
    static #NO_CLAMP = Object.freeze({ clampUv: false })
    // The synchronous solver reuses packed partial derivatives, seed and current positions, and UV coordinates.
    // Evaluations cannot re-enter this loop. Each read follows a write and returned arrays have independent storage.
    static #state = new Float64Array(18)
    static #seedPoint = new Float64Array(3)
    static #valuePoint = new Float64Array(3)
    static #uv = [0.5, 0.5]

    /**
     * Refines a continuation seed until the residual is normal to the surface.
     *
     * The update uses both first and second partial derivatives of the surface.
     * Require a small parameter step and a tangential residual below the geometric
     * tolerance. A small change in distance alone can leave a visible error in
     * the parameter-space curve near a shallow minimum.
     *
     * Evaluate derivatives through second order before the separate position lookup.
     * Both advance the retained knot spans. In the first iteration, a cached seed point
     * allows the position lookup to wait until the surface normal passes its singularity check.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} curvePoint Fixed source-curve point in model space.
     * @param {number[]} seedUv Initial UV seed.
     * @param {{maxPrecision?: number, precision?: number, snapToBounds?: boolean, onNewtonTrace?: (trace: object) => void}} [options={}]
     * Projection precision, optional gap limit, boundary snapping and callback receiving the final trace even on failure.
     * @returns {{uv: number[], residualMagnitude: number, distance: number, gap?: number}|null}
     * Refined coordinates, squared distance and gap, or null if no admissible step converges.
     */
    static refine(surface, curvePoint, seedUv, options = {}) {
        const projectionPrecision = BsplineProjectionResolution.resolveProjectionPrecision(options)
        const parameterTolerance = BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(surface, seedUv, projectionPrecision)
        const uLower = surface.uDomain[0] - parameterTolerance[0]
        const uUpper = surface.uDomain[1] + parameterTolerance[0]
        const vLower = surface.vDomain[0] - parameterTolerance[1]
        const vUpper = surface.vDomain[1] + parameterTolerance[1]
        // Start at the supplied coordinate. Periodic evaluation wraps unbounded parameters
        // internally. Clamping a seed first could change the initial step and force an
        // unnecessary global search. Check extended bounds only after the first update.
        let currentU = seedUv[0]
        let currentV = seedUv[1]
        const state = BsplineSurfaceNewton.#state
        const seedPoint = BsplineSurfaceNewton.#seedPoint
        const valuePoint = BsplineSurfaceNewton.#valuePoint
        // Evaluators consume the current UV synchronously without retaining it.
        const uv = BsplineSurfaceNewton.#uv
        uv[0] = currentU
        uv[1] = currentV
        const hasSeedPoint = CachedSurfaceEvaluation.evaluateCachedPointInto(surface, uv, 0, BsplineSurfaceNewton.#NO_CLAMP, seedPoint, 0)
        if (!hasSeedPoint) {
            // A derivative evaluation may populate the span cache. Retry the position lookup
            // once, keeping the point from the derivative evaluation if the span remains unavailable.
            BsplineSurfaceNewton.#evaluateDerivativesInto(surface, uv, 0, state)
            if (!CachedSurfaceEvaluation.evaluateCachedPointInto(surface, uv, 0, BsplineSurfaceNewton.#NO_CLAMP, seedPoint, 0)) {
                seedPoint[0] = state[0]
                seedPoint[1] = state[1]
                seedPoint[2] = state[2]
            }
        }
        const firstDistance = GeometryMath.pointDistanceSquared(curvePoint, seedPoint)
        const trace =
            typeof options?.onNewtonTrace === 'function'
                ? {
                      seedUv: [currentU, currentV],
                      curvePoint: curvePoint.slice(),
                      precision: projectionPrecision,
                      extendedBounds: [
                          [uLower, uUpper],
                          [vLower, vUpper]
                      ],
                      firstResidual: [curvePoint[0] - seedPoint[0], curvePoint[1] - seedPoint[1], curvePoint[2] - seedPoint[2]],
                      steps: [],
                      result: 0,
                      solutionUv: null
                  }
                : null
        const coincidenceTolerance = 1e-7
        const squaredCoincidenceTolerance = coincidenceTolerance * coincidenceTolerance

        for (let iteration = 0; iteration < 25; iteration += 1) {
            uv[0] = currentU
            uv[1] = currentV
            const usesSeedPoint = iteration === 0 && hasSeedPoint
            BsplineSurfaceNewton.#evaluateDerivativesInto(surface, uv, 2, state)
            // Use the cached seed for the first iteration. Otherwise read the current position,
            // falling back to the point returned with the derivatives when necessary.
            let pointX = seedPoint[0]
            let pointY = seedPoint[1]
            let pointZ = seedPoint[2]
            if (!usesSeedPoint) {
                const evaluated = CachedSurfaceEvaluation.evaluateCachedPointInto(
                    surface,
                    uv,
                    0,
                    BsplineSurfaceNewton.#NO_CLAMP,
                    valuePoint,
                    0
                )
                pointX = evaluated ? valuePoint[0] : state[0]
                pointY = evaluated ? valuePoint[1] : state[1]
                pointZ = evaluated ? valuePoint[2] : state[2]
            }
            const tangentUX = state[3]
            const tangentUY = state[4]
            const tangentUZ = state[5]
            const tangentVX = state[6]
            const tangentVY = state[7]
            const tangentVZ = state[8]
            // The cross product of the two tangents gives the unnormalized surface normal.
            const normalX = tangentUY * tangentVZ - tangentUZ * tangentVY
            const normalY = tangentUZ * tangentVX - tangentUX * tangentVZ
            const normalZ = tangentUX * tangentVY - tangentUY * tangentVX
            const tangentULengthSquared = tangentUX * tangentUX + tangentUY * tangentUY + tangentUZ * tangentUZ
            const tangentVLengthSquared = tangentVX * tangentVX + tangentVY * tangentVY + tangentVZ * tangentVZ
            const normalLengthSquared = normalX * normalX + normalY * normalY + normalZ * normalZ
            if (!Number.isFinite(normalLengthSquared) || normalLengthSquared < 1e-10) {
                break
            }

            // Compute the residual with the separate position evaluator. Its last rounding bit
            // can differ from the position returned with the derivatives, affecting normalized
            // coefficients of the resulting parameter-space line. Only the cached seed still
            // needs this lookup because every later iteration performed it above.
            let valueX = pointX
            let valueY = pointY
            let valueZ = pointZ
            if (
                usesSeedPoint &&
                CachedSurfaceEvaluation.evaluateCachedPointInto(surface, uv, 0, BsplineSurfaceNewton.#NO_CLAMP, valuePoint, 0)
            ) {
                valueX = valuePoint[0]
                valueY = valuePoint[1]
                valueZ = valuePoint[2]
            }
            const residualX = curvePoint[0] - valueX
            const residualY = curvePoint[1] - valueY
            const residualZ = curvePoint[2] - valueZ
            const tangentDot = tangentUX * tangentVX + tangentUY * tangentVY + tangentUZ * tangentVZ
            const residualSecondU = residualX * state[9] + residualY * state[10] + residualZ * state[11]
            const residualSecondV = residualX * state[15] + residualY * state[16] + residualZ * state[17]
            const residualCross = residualX * state[12] + residualY * state[13] + residualZ * state[14]
            const discriminant =
                -normalLengthSquared +
                tangentVLengthSquared * residualSecondU +
                tangentULengthSquared * residualSecondV -
                2 * residualCross * tangentDot +
                residualCross * residualCross -
                residualSecondU * residualSecondV
            if (!Number.isFinite(discriminant) || Math.abs(discriminant) < 1e-10) {
                break
            }

            // Form the U numerator from the normal crossed with the V tangent.
            // Add the pure V correction before subtracting the mixed correction to preserve rounding.
            const duX = normalY * tangentVZ - normalZ * tangentVY + tangentUX * residualSecondV - tangentVX * residualCross
            const duY = normalZ * tangentVX - normalX * tangentVZ + tangentUY * residualSecondV - tangentVY * residualCross
            const duZ = normalX * tangentVY - normalY * tangentVX + tangentUZ * residualSecondV - tangentVZ * residualCross
            // For V, reverse the cross product order and exchange the roles of the tangents.
            const dvX = tangentUY * normalZ - tangentUZ * normalY + tangentVX * residualSecondU - tangentUX * residualCross
            const dvY = tangentUZ * normalX - tangentUX * normalZ + tangentVY * residualSecondU - tangentUY * residualCross
            const dvZ = tangentUX * normalY - tangentUY * normalX + tangentVZ * residualSecondU - tangentUZ * residualCross

            const inverseDiscriminant = 1 / discriminant
            const stepU = (residualX * duX + residualY * duY + residualZ * duZ) * inverseDiscriminant
            const stepV = (residualX * dvX + residualY * dvY + residualZ * dvZ) * inverseDiscriminant
            trace?.steps.push({
                iteration,
                uv: [currentU, currentV],
                point: [pointX, pointY, pointZ],
                residual: [residualX, residualY, residualZ],
                tangentU: [tangentUX, tangentUY, tangentUZ],
                tangentV: [tangentVX, tangentVY, tangentVZ],
                secondU: [state[9], state[10], state[11]],
                secondV: [state[15], state[16], state[17]],
                crossDerivative: [state[12], state[13], state[14]],
                discriminant,
                delta: [stepU, stepV]
            })
            currentU += stepU
            currentV += stepV

            if (currentU < uLower || currentU > uUpper || currentV < vLower || currentV > vUpper) {
                break
            }

            const computedResolution = Math.max(1e-12, (currentU + currentV) * 1e-15)
            if (Math.abs(stepU) + Math.abs(stepV) > computedResolution) {
                continue
            }

            const residualDistance = residualX * residualX + residualY * residualY + residualZ * residualZ
            // Reject even a sub-tolerance increase over the initial squared distance.
            // An absolute allowance would change when the caller restarts the search.
            if (residualDistance > firstDistance) {
                break
            }

            const residualNormal = residualX * normalX + residualY * normalY + residualZ * normalZ
            if (residualDistance - (residualNormal * residualNormal) / normalLengthSquared > squaredCoincidenceTolerance) {
                break
            }

            const resultType = normalLengthSquared < 0.01 * tangentULengthSquared * tangentVLengthSquared ? 2 : 1
            return BsplineSurfaceNewton.#finish(
                surface,
                curvePoint,
                [currentU, currentV],
                resultType,
                projectionPrecision,
                parameterTolerance,
                options,
                trace
            )
        }

        if (trace) {
            options.onNewtonTrace(trace)
        }

        return null
    }

    /**
     * Snaps a converged UV to nearby bounds unless disabled, then measures the 3D gap.
     * For a nearly singular normal or excessive gap, accept an equally close or closer isocurve solution.
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} curvePoint Fixed source-curve point in model space.
     * @param {number[]} uv Newly owned converged UV.
     * @param {1|2} resultType Use 1 for a regular normal or 2 for a nearly singular normal.
     * @param {number} projectionPrecision Resolved 3D projection precision.
     * @param {number[]} parameterTolerance U and V tolerances used to extend the surface domain.
     * @param {{maxPrecision?: number, snapToBounds?: boolean, onNewtonTrace?: (trace: object) => void}} options
     * Gap limit, snapping and trace callback.
     * @param {object|null} trace Diagnostic record to complete and report, or null.
     * @returns {{uv: number[], residualMagnitude: number, distance: number, gap: number}} Selected UV, squared distance and 3D gap.
     */
    static #finish(surface, curvePoint, uv, resultType, projectionPrecision, parameterTolerance, options, trace) {
        const coincidenceTolerance = 1e-7
        const solutionUv =
            options?.snapToBounds === false
                ? uv
                : BsplineProjectionResolution.snapSurfaceCurveProjectionUvToBounds(surface, uv, parameterTolerance)
        const solutionPoint =
            CachedSurfaceEvaluation.evaluateCachedPoint(surface, solutionUv, BsplineSurfaceNewton.#NO_CLAMP) ??
            BsplineSurface.evaluatePoint(surface, solutionUv, BsplineSurfaceNewton.#NO_CLAMP)
        const solutionDistance = GeometryMath.pointDistanceSquared(curvePoint, solutionPoint)
        const solutionGap = Math.sqrt(Math.max(solutionDistance, 0))
        const maxPrecision = Number(options?.maxPrecision) || 0

        if (resultType === 2 || (maxPrecision > 0 && solutionGap - maxPrecision > coincidenceTolerance)) {
            const isoRefined = BsplineIsoProjection.refineBsplineSurfaceProjectionByIsoCurves(
                surface,
                curvePoint,
                solutionUv,
                solutionDistance,
                {
                    precision: projectionPrecision,
                    onTrace:
                        typeof process !== 'undefined' && process?.env?.DEBUG_ISO_CURVE_ROOT === '1'
                            ? (isoTrace) => console.log('ISO_REFINEMENT', JSON.stringify({ curvePoint, ...isoTrace }))
                            : undefined
                }
            )
            const isoGap = Math.sqrt(Math.max(isoRefined.distance, 0))
            if (solutionGap >= isoGap) {
                if (trace) {
                    trace.result = resultType
                    trace.solutionUv = isoRefined.uv.slice()
                    options.onNewtonTrace(trace)
                }
                return {
                    uv:
                        options?.snapToBounds === false
                            ? isoRefined.uv
                            : BsplineProjectionResolution.snapSurfaceCurveProjectionUvToBounds(
                                  surface,
                                  isoRefined.uv,
                                  parameterTolerance
                              ),
                    residualMagnitude: isoRefined.distance,
                    distance: isoRefined.distance,
                    gap: isoGap
                }
            }
        }

        if (trace) {
            trace.result = resultType
            trace.solutionUv = solutionUv.slice()
            options.onNewtonTrace(trace)
        }

        return {
            uv: solutionUv,
            residualMagnitude: solutionDistance,
            distance: solutionDistance,
            gap: solutionGap
        }
    }

    /**
     * Writes the adaptor derivative state used by ordered projection into packed storage.
     *
     * At an exact parameter bound use derivatives from the adjacent span. Other coordinates
     * use the cached span polynomial. When a span is unavailable, evaluate the basis directly.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {number} derivativeOrder Highest partial-derivative order to evaluate.
     * @param {import('../evaluation/types.mjs').PackedDerivativeState} out Destination for the state.
     * @returns {void}
     */
    static #evaluateDerivativesInto(surface, uv, derivativeOrder, out) {
        const options = BsplineSurfaceNewton.#NO_CLAMP
        if (BsplineSurfaceNewton.#isOnAdaptorBoundary(surface, uv)) {
            const local = CachedSurfaceEvaluation.evaluateLocalDerivativeState(surface, uv, options)
            copyDerivativeState(local ?? BsplineSurface.evaluateDerivativeState(surface, uv, derivativeOrder, options), out)
            return
        }
        if (!CachedSurfaceEvaluation.evaluateCachedDerivativeStateInto(surface, uv, derivativeOrder, options, out)) {
            copyDerivativeState(BsplineSurface.evaluateDerivativeState(surface, uv, derivativeOrder, options), out)
        }
    }

    /**
     * Checks whether either coordinate equals an endpoint of its surface domain.
     * Guard each domain before reading it to keep missing values out of the numeric
     * comparison and avoid boxing a coordinate. An absent domain matches nothing.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @returns {boolean} Whether derivative evaluation should use the boundary-local path.
     */
    static #isOnAdaptorBoundary(surface, uv) {
        if (surface?.type !== 'bspline_surface') {
            return false
        }
        const u = uv[0]
        const uDomain = surface.uDomain
        if (uDomain !== null && uDomain !== undefined && (u === uDomain[0] || u === uDomain[1])) {
            return true
        }
        const v = uv[1]
        const vDomain = surface.vDomain
        return vDomain !== null && vDomain !== undefined && (v === vDomain[0] || v === vDomain[1])
    }
}
