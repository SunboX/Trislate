import { CachedSurfaceEvaluation } from '../evaluation/surface-evaluation-cache.mjs'
import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { BsplineSurfaceExtrema } from '../extrema/surface-extrema.mjs'
import { BsplineSurface } from '../evaluation/surface-evaluation.mjs'
import { BsplineIsoProjection } from './surface-iso-curve-projection.mjs'
import { BsplineProjectionResolution } from './surface-projection-resolution.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { CurveGeometry, GeometryMath } from '../../analytic/vector-utils.mjs'
import { isBsplineSurfaceC0 } from '../domain/surface-continuity.mjs'
import { resolveBsplineSurfaceEvaluationContext, withBsplineSurfaceEvaluationContext } from '../evaluation/surface-evaluation-context.mjs'
import { evaluatePreparedBsplineSurfaceGridPoints } from '../evaluation/prepared-bspline-surface-grid.mjs'
import { BsplineSurfaceNewton } from './surface-newton.mjs'

/** Projects points and curves onto B-spline surfaces by refining candidate distance minima. */
export class BsplineSurfaceProjection {
    /**
     * Projects one 3D point onto a B-spline surface inside one reusable evaluation scope.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @param {number[]|null} [seedUv=null] Optional starting surface parameters.
     * @param {object} [options={}] Projection options.
     * @returns {number[]} Projected surface parameters.
     */
    static projectPointToSurface(surface, point, seedUv = null, options = {}) {
        const evaluationContext = resolveBsplineSurfaceEvaluationContext(surface, options)
        if (evaluationContext) {
            const surfaceContext = evaluationContext.resolveSurface(surface)
            const usesDefaultProjection = seedUv === null && options != null && Object.keys(options).length === 0
            if (usesDefaultProjection) {
                const cachedProjection = surfaceContext.getPointProjection(point)
                if (cachedProjection !== undefined) {
                    return cachedProjection.slice()
                }
            }

            const projection = BsplineSurfaceProjection.#projectPointToBsplineSurfaceWithContext(surface, point, seedUv, options)
            if (usesDefaultProjection) {
                surfaceContext.setPointProjection(point, projection)
            }
            return projection
        }
        return withBsplineSurfaceEvaluationContext(surface, () => BsplineSurfaceProjection.#projectPointToBsplineSurfaceWithContext(surface, point, seedUv, options))
    }

    /**
     * Projects a fixed point of a source curve onto a B-spline surface.
     *
     * Hold the curve parameter fixed while solving for a residual perpendicular to both
     * surface tangents. The previous UV is the first seed, so successive samples of a
     * parameter-space curve can follow the same local minimum through a region with
     * several valid projections. A global candidate is also tested unless a usable
     * continuation seed is the only one requested.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Fixed curve parameter.
     * @param {number[]|null} [seedUv=null] Optional local UV seed.
     * @param {{continuationOnly?: boolean, allowOutOfBounds?: boolean, snapToBounds?: boolean, precision?: number, maxPrecision?: number,
     * curvePoint?: number[], onNewtonTrace?: (trace: object) => void, onProjectionResult?: (result: object|null) => void}} [options={}]
     * Seed and boundary policies, tolerances, optional precomputed point, and callbacks for solver traces and the selected solution.
     * @returns {number[]} Local projected UV parameters.
     * @internal
     */
    static projectCurveParameterToSurface(surface, curve, parameter, seedUv = null, options = {}) {
        const curvePoint = Array.isArray(options?.curvePoint)
            ? options.curvePoint
            : (BsplineCurve.evaluateDerivatives(curve, parameter, 1)[0] ?? BsplineCurve.evaluatePoint(curve, parameter))
        const candidateSeeds = []
        const allowOutOfBounds = options?.allowOutOfBounds === true
        if (Array.isArray(seedUv) && seedUv.length >= 2 && Number.isFinite(seedUv[0]) && Number.isFinite(seedUv[1])) {
            candidateSeeds.push(
                allowOutOfBounds ? seedUv.slice(0, 2) : [GeometryMath.clampToRange(seedUv[0], surface.uDomain), GeometryMath.clampToRange(seedUv[1], surface.vDomain)]
            )
        }
        if (candidateSeeds.length === 0 || options?.continuationOnly !== true) {
            candidateSeeds.push(
                BsplineSurfaceProjection.projectPointToSurface(surface, curvePoint, null, {
                    allowOutOfBounds,
                    precision: options?.precision,
                    snapToBounds: options?.snapToBounds
                })
            )
        }

        /** @type {{uv: number[], residualMagnitude: number, distance: number}|null} */
        let bestSolution = null
        for (const candidateSeed of candidateSeeds) {
            if (
                bestSolution &&
                Math.abs(candidateSeed[0] - bestSolution.uv[0]) <= 1e-9 &&
                Math.abs(candidateSeed[1] - bestSolution.uv[1]) <= 1e-9
            ) {
                continue
            }

            const candidateSolution = BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeed(surface, curvePoint, candidateSeed, {
                snapToBounds: options?.snapToBounds !== false,
                precision: options?.precision,
                maxPrecision: options?.maxPrecision,
                fallbackToGlobalOnNewtonFailure: options?.continuationOnly === true,
                onNewtonTrace: options?.onNewtonTrace
            })
            if (
                !bestSolution ||
                candidateSolution.residualMagnitude + 1e-18 < bestSolution.residualMagnitude ||
                (candidateSolution.residualMagnitude <= bestSolution.residualMagnitude + 1e-18 &&
                    candidateSolution.distance + 1e-12 < bestSolution.distance)
            ) {
                bestSolution = candidateSolution
            }
        }

        options?.onProjectionResult?.(bestSolution)
        return bestSolution?.uv?.slice?.() ?? candidateSeeds[0] ?? [0, 0]
    }

    /**
     * Refines one fixed curve-parameter seed against a B-spline surface using the bounded projector solve.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} curvePoint Fixed source-curve point in model space.
     * @param {number[]} seedUv Initial UV seed.
     * @param {{snapToBounds?: boolean, precision?: number, maxPrecision?: number, fallbackToGlobalOnNewtonFailure?: boolean,
     * allowOutOfBounds?: boolean, onNewtonTrace?: (trace: object) => void}} [options={}]
     * Tolerances, domain and fallback policies and optional solve callback.
     * @returns {{uv: number[], residualMagnitude: number, distance: number}} Best refined UV plus quality metrics.
     * @internal
     */
    static refineCurveParameterToSurfaceFromSeed(surface, curvePoint, seedUv, options = {}) {
        const computedSolution = BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(surface, curvePoint, seedUv, options)
        if (computedSolution) {
            return computedSolution
        }

        if (options?.fallbackToGlobalOnNewtonFailure === true) {
            const globalUv = BsplineSurfaceProjection.projectPointToSurface(surface, curvePoint, null, {
                precision: options?.precision,
                onSurfaceProjectionTrace: options?.onNewtonTrace,
                onIsoProjectionTrace: options?.onNewtonTrace
            })
            const globalPoint = BsplineSurface.evaluatePoint(surface, globalUv, { clampUv: false })
            const globalDistance = GeometryMath.pointDistanceSquared(curvePoint, globalPoint)
            return {
                uv: globalUv,
                residualMagnitude: globalDistance,
                distance: globalDistance,
                gap: Math.sqrt(Math.max(globalDistance, 0))
            }
        }

        const projectedUv = BsplineSurfaceProjection.projectPointToSurface(surface, curvePoint, seedUv, {
            allowOutOfBounds: options?.allowOutOfBounds === true,
            precision: options?.precision,
            snapToBounds: options?.snapToBounds
        })
        const projectedDistance = GeometryMath.pointDistanceSquared(curvePoint, BsplineSurface.evaluatePoint(surface, projectedUv, { clampUv: false }))
        return {
            uv: options?.snapToBounds === false ? projectedUv : GeometryMath.clampBsplineSurfaceUv(surface, projectedUv),
            residualMagnitude: projectedDistance,
            distance: projectedDistance
        }
    }

    /**
     * Refines a continuation seed using the surface tangents and second partial derivatives.
     * The solver in {@link BsplineSurfaceNewton.refine} preserves the evaluation order across knot spans.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} curvePoint Fixed source-curve point in model space.
     * @param {number[]} seedUv Initial UV seed.
     * @param {{maxPrecision?: number, precision?: number, snapToBounds?: boolean, onNewtonTrace?: (trace: object) => void}} [options={}]
     * Tolerances, optional boundary snapping and callback for the completed solve.
     * @returns {{uv: number[], residualMagnitude: number, distance: number, gap?: number}|null}
     * Refined coordinates and error measures, or null on failure.
     * @internal
     */
    static refineCurveParameterToSurfaceFromSeedWithNewton(surface, curvePoint, seedUv, options = {}) {
        return BsplineSurfaceNewton.refine(surface, curvePoint, seedUv, options)
    }

    /**
     * Refines one B-spline closest-point seed with a local Gauss-Newton solve.
     *
     * A coarse grid identifies a neighborhood of the minimum. Fit the residual to the two
     * surface tangents and try successively shorter steps in that direction. Clamping
     * each step to the permitted domain also admits minima on the boundary.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @param {number[]} seedUv Initial UV seed.
     * @param {number} seedDistance Initial squared point distance.
     * @param {{precision?: number, allowOutOfBounds?: boolean}} [options={}]
     * Whether to extend the domain and the spatial tolerance used to do so.
     * @returns {{uv: number[], distance: number}} Refined UV plus squared point distance.
     * @internal
     */
    static refineSurfaceProjection(surface, point, seedUv, seedDistance, options = {}) {
        const precision = BsplineProjectionResolution.resolveProjectionPrecision({ precision: options?.precision })
        const parameterTolerance =
            options?.allowOutOfBounds === true ? BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(surface, seedUv, precision) : [0, 0]
        const uBounds = [surface.uDomain[0] - parameterTolerance[0], surface.uDomain[1] + parameterTolerance[0]]
        const vBounds = [surface.vDomain[0] - parameterTolerance[1], surface.vDomain[1] + parameterTolerance[1]]
        let bestU = GeometryMath.clampToRange(seedUv[0], uBounds)
        let bestV = GeometryMath.clampToRange(seedUv[1], vBounds)
        let bestDistance = seedDistance

        for (let iteration = 0; iteration < 24; iteration += 1) {
            const state = BsplineSurface.evaluateDerivativeState(surface, [bestU, bestV], 1, { clampUv: false })
            const residual = Vector3.subtract(point, state.point)
            const currentDistance = GeometryMath.pointDistanceSquared(point, state.point)
            if (currentDistance + 1e-12 < bestDistance) {
                bestDistance = currentDistance
            }

            const a11 = Vector3.dot(state.tangentU, state.tangentU)
            const a12 = Vector3.dot(state.tangentU, state.tangentV)
            const a22 = Vector3.dot(state.tangentV, state.tangentV)
            const determinant = a11 * a22 - a12 * a12
            if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-18) {
                break
            }

            const b1 = Vector3.dot(state.tangentU, residual)
            const b2 = Vector3.dot(state.tangentV, residual)
            const deltaU = (b1 * a22 - a12 * b2) / determinant
            const deltaV = (a11 * b2 - a12 * b1) / determinant
            if (!Number.isFinite(deltaU) || !Number.isFinite(deltaV)) {
                break
            }

            let improved = false
            for (const scale of [1, 0.5, 0.25, 0.125, 0.0625, 0.03125, 0.015625]) {
                const candidateU = GeometryMath.clampToRange(bestU + deltaU * scale, uBounds)
                const candidateV = GeometryMath.clampToRange(bestV + deltaV * scale, vBounds)
                const candidatePoint = BsplineSurface.evaluatePoint(surface, [candidateU, candidateV], { clampUv: false })
                const candidateDistance = GeometryMath.pointDistanceSquared(point, candidatePoint)
                if (candidateDistance + 1e-12 < bestDistance) {
                    bestU = candidateU
                    bestV = candidateV
                    bestDistance = candidateDistance
                    improved = true
                    break
                }
            }

            if (!improved || Math.max(Math.abs(deltaU), Math.abs(deltaV)) < 1e-12) {
                break
            }
        }

        return {
            uv: [bestU, bestV],
            distance: bestDistance
        }
    }

    /**
     * Refines a point projection using the same Newton solve as curve continuation.
     *
     * A straight parameter-space segment can be defined solely by its projected endpoints.
     * Using a consistent local solver for those endpoints and intermediate curve samples
     * helps them follow the same minimum on surfaces with several projection branches.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @param {number[]} seedUv Initial UV seed.
     * @param {{maxPrecision?: number, precision?: number, snapToBounds?: boolean, onNewtonTrace?: (trace: object) => void}} [options={}]
     * Tolerances, boundary snapping and optional callback for the completed solve.
     * @returns {{uv: number[], distance: number}|null} Refined parameters and squared distance, or null if the solve fails.
     * @internal
     */
    static refineSurfaceProjectionWithNewton(surface, point, seedUv, options = {}) {
        const computedSolution = BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(surface, point, seedUv, options)
        if (!computedSolution) {
            return null
        }

        return {
            uv: computedSolution.uv,
            distance: computedSolution.distance
        }
    }

    /**
     * Projects one 3D point into the parameter space of a linearly extruded surface.
     *
     * @param {object} surface Linear extrusion descriptor.
     * @param {number[]} point 3D point in model space.
     * @param {number|null} [seedParameter=null] Optional local basis-curve seed.
     * @returns {number[]} Surface parameters.
     * @internal
     */
    static projectPointToLinearExtrusion(surface, point, seedParameter = null) {
        const u = CurveGeometry.findClosestParameter(surface.basisCurve, point, surface.extrusionVector, seedParameter)
        const curvePoint = CurveGeometry.evaluatePoint(surface.basisCurve, u)
        const delta = Vector3.subtract(point, curvePoint)
        const extrusionLengthSquared = Vector3.dot(surface.extrusionVector, surface.extrusionVector)
        const v = extrusionLengthSquared > 1e-9 ? Vector3.dot(delta, surface.extrusionVector) / extrusionLengthSquared : 0
        return [u, v]
    }

    /**
     * Projects one 3D point while its surface evaluation context is active.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @param {number[]|null} seedUv Optional starting surface parameters.
     * @param {object} options Projection options.
     * @returns {number[]} Projected surface parameters.
     * @private
     */
    static #projectPointToBsplineSurfaceWithContext(surface, point, seedUv, options) {
        if (seedUv === null && options?.allowOutOfBounds !== true) {
            const precision = BsplineProjectionResolution.resolveProjectionPrecision({ precision: options?.precision })
            const parameterTolerance = BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(
                surface,
                [(surface.uDomain[0] + surface.uDomain[1]) / 2, (surface.vDomain[0] + surface.vDomain[1]) / 2],
                precision
            )
            const closureDelta = BsplineSurfaceProjection.#resolveSplineClosureGap(surface)
            const extremaExtension = [Math.min(closureDelta[0], parameterTolerance[0]), Math.min(closureDelta[1], parameterTolerance[1])]
            const computedExtrema = BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(surface, point, {
                bounds: [
                    [surface.uDomain[0] - extremaExtension[0], surface.uDomain[1] + extremaExtension[0]],
                    [surface.vDomain[0] - extremaExtension[1], surface.vDomain[1] + extremaExtension[1]]
                ]
            })
            if (computedExtrema) {
                return BsplineSurfaceProjection.#refineSurfaceProjectionFromExtrema(surface, point, computedExtrema, precision, options)
            }
            // When the extrema search finds no stationary point, start the alternating
            // isocurve search at the natural domain midpoint. A different seed can select
            // a different branch of the projected curve.
            const midpoint = [(surface.uDomain[0] + surface.uDomain[1]) / 2, (surface.vDomain[0] + surface.vDomain[1]) / 2]
            const midpointPoint =
                CachedSurfaceEvaluation.evaluateCachedPoint(surface, midpoint, { clampUv: false }) ??
                BsplineSurface.evaluatePoint(surface, midpoint, { clampUv: false })
            return BsplineIsoProjection.refineBsplineSurfaceProjectionByIsoCurves(surface, point, midpoint, GeometryMath.pointDistanceSquared(point, midpointPoint), {
                precision,
                onTrace: options?.onIsoProjectionTrace
            }).uv
        }

        const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
        const uSampleCount = Math.max(6, Math.min(24, surface.controlPoints.length * 4))
        const vSampleCount = Math.max(12, Math.min(48, surface.controlPoints[0].length * 3))
        const precision = BsplineProjectionResolution.resolveProjectionPrecision({ precision: options?.precision })
        const parameterTolerance =
            options?.allowOutOfBounds === true
                ? BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(
                      surface,
                      Array.isArray(seedUv) && seedUv.length >= 2
                          ? seedUv
                          : [(surface.uDomain[0] + surface.uDomain[1]) / 2, (surface.vDomain[0] + surface.vDomain[1]) / 2],
                      precision
                  )
                : [0, 0]
        const uBounds = [surface.uDomain[0] - parameterTolerance[0], surface.uDomain[1] + parameterTolerance[0]]
        const vBounds = [surface.vDomain[0] - parameterTolerance[1], surface.vDomain[1] + parameterTolerance[1]]
        const [uStart, uEnd] = uBounds
        const [vStart, vEnd] = vBounds
        const coarseSeedLimit = 16

        let bestU = uStart
        let bestV = vStart
        let bestDistance = Infinity
        const coarseSeeds = []

        /**
         * Retains one coarse closest-point seed for later ordered refinement.
         *
         * The nearest grid point can belong to a different local minimum than the closest
         * point on the continuous surface. Retain several distinct candidates in distance
         * order so the solver can compare minima after refinement.
         *
         * @param {number} u Coarse sampled U coordinate.
         * @param {number} v Coarse sampled V coordinate.
         * @param {number} distance Squared distance to the target at this sample.
         * @returns {void}
         */
        function registerCoarseSeed(u, v, distance) {
            if (!Number.isFinite(distance)) {
                return
            }

            const duplicate = coarseSeeds.find((candidate) => Math.abs(candidate.uv[0] - u) <= 1e-12 && Math.abs(candidate.uv[1] - v) <= 1e-12)
            if (duplicate) {
                if (distance < duplicate.distance) {
                    duplicate.distance = distance
                }
                return
            }

            let insertIndex = coarseSeeds.findIndex((candidate) => distance < candidate.distance)
            if (insertIndex === -1) {
                insertIndex = coarseSeeds.length
            }
            coarseSeeds.splice(insertIndex, 0, { uv: [u, v], distance })
            if (coarseSeeds.length > coarseSeedLimit) {
                coarseSeeds.length = coarseSeedLimit
            }
        }

        const { uParameters, vParameters, coarsePoints } = surfaceContext
            ? surfaceContext.resolvePointProjectionCoarseGrid(uStart, uEnd, uSampleCount, vStart, vEnd, vSampleCount, () =>
                  BsplineSurfaceProjection.#buildBsplineSurfaceProjectionCoarseGrid(surface, uStart, uEnd, uSampleCount, vStart, vEnd, vSampleCount, options)
              )
            : BsplineSurfaceProjection.#buildBsplineSurfaceProjectionCoarseGrid(surface, uStart, uEnd, uSampleCount, vStart, vEnd, vSampleCount, options)
        let coarsePointIndex = 0
        for (let uIndex = 0; uIndex <= uSampleCount; uIndex += 1) {
            const u = uParameters[uIndex]
            for (let vIndex = 0; vIndex <= vSampleCount; vIndex += 1) {
                const v = vParameters[vIndex]
                const candidate = coarsePoints[coarsePointIndex]
                coarsePointIndex += 1
                const distance = GeometryMath.pointDistanceSquared(point, candidate)
                registerCoarseSeed(u, v, distance)
                if (distance < bestDistance) {
                    bestDistance = distance
                    bestU = u
                    bestV = v
                }
            }
        }

        const candidateSeeds = coarseSeeds.length > 0 ? coarseSeeds.slice() : [{ uv: [bestU, bestV], distance: bestDistance }]

        if (Array.isArray(seedUv) && seedUv.length >= 2 && Number.isFinite(seedUv[0]) && Number.isFinite(seedUv[1])) {
            const clampedSeed = [GeometryMath.clampToRange(seedUv[0], uBounds), GeometryMath.clampToRange(seedUv[1], vBounds)]
            registerCoarseSeed(
                clampedSeed[0],
                clampedSeed[1],
                GeometryMath.pointDistanceSquared(point, BsplineSurface.evaluatePoint(surface, clampedSeed, { clampUv: false }))
            )
            if (
                !candidateSeeds.some(
                    (candidate) => Math.abs(candidate.uv[0] - clampedSeed[0]) <= 1e-12 && Math.abs(candidate.uv[1] - clampedSeed[1]) <= 1e-12
                )
            ) {
                candidateSeeds.push({
                    uv: clampedSeed,
                    distance: GeometryMath.pointDistanceSquared(point, BsplineSurface.evaluatePoint(surface, clampedSeed, { clampUv: false }))
                })
            }
        }

        for (const candidate of candidateSeeds) {
            const refined =
                BsplineSurfaceProjection.refineSurfaceProjectionWithNewton(surface, point, candidate.uv, options) ??
                BsplineSurfaceProjection.refineSurfaceProjection(surface, point, candidate.uv, candidate.distance, options)
            if (refined.distance < bestDistance) {
                bestU = refined.uv[0]
                bestV = refined.uv[1]
                bestDistance = refined.distance
            }
        }

        if (options?.allowOutOfBounds !== true) {
            const computedIsoRefined = BsplineIsoProjection.refineBsplineSurfaceProjectionByIsoCurves(surface, point, [bestU, bestV], bestDistance, {
                precision
            })
            bestU = computedIsoRefined.uv[0]
            bestV = computedIsoRefined.uv[1]
            bestDistance = computedIsoRefined.distance
        }

        return [bestU, bestV]
    }

    /**
     * Refines the minimum from the global search before interpolating a parameter-space curve.
     *
     * When the gap exceeds the requested precision, try a local Newton correction and
     * then compare projections onto boundary and interior isocurves. Small differences
     * in the selected UV can change the coefficients of the interpolated curve.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point Projected 3D point.
     * @param {{uv: number[], distance: number}} extrema Initial minimum and squared distance.
     * @param {number} precision Requested 3D projection precision.
     * @param {{onSurfaceProjectionTrace?: (trace: object) => void, onIsoProjectionTrace?: (trace: object) => void}} [options={}]
     * Optional callbacks for the final candidate comparison and the alternating isocurve search.
     * @returns {number[]} Selected U and V coordinates.
     * @private
     */
    static #refineSurfaceProjectionFromExtrema(surface, point, extrema, precision, options = {}) {
        let bestUv = extrema.uv.slice(0, 2)
        // Recompute distance with the position evaluator before comparing it with the Newton result.
        // The point obtained during second-order evaluation can round differently at the same UV,
        // reversing a close comparison.
        let bestDistance = GeometryMath.pointDistanceSquared(
            point,
            CachedSurfaceEvaluation.evaluateCachedPoint(surface, bestUv, { clampUv: false }) ??
                BsplineSurface.evaluatePoint(surface, bestUv, { clampUv: false })
        )
        if (!(Math.sqrt(bestDistance) > precision)) {
            return bestUv
        }

        const newton = BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(surface, point, bestUv, {
            precision,
            snapToBounds: false
        })
        // Compare the unsquared gaps. Different squared distances can round to the same
        // square root, in which case the initial minimum retains priority.
        if (newton && newton.gap < Math.sqrt(bestDistance)) {
            bestUv = newton.uv.slice(0, 2)
            bestDistance = newton.distance
        }

        // A small tangential residual can end the search only above C0 continuity.
        // A repeated knot with discontinuous tangents still needs an isocurve search.
        if (!isBsplineSurfaceC0(surface) && Math.sqrt(Math.max(bestDistance, 0)) < 10 * precision) {
            const state = BsplineSurface.evaluateDerivativeState(surface, bestUv, 1, { clampUv: false })
            const normal = Vector3.cross(state.tangentU, state.tangentV)
            const normalLengthSquared = Vector3.dot(normal, normal)
            if (normalLengthSquared > 1e-10) {
                const residual = Vector3.subtract(point, state.point)
                const normalProjection = Vector3.dot(residual, normal)
                const tangentialDistanceSquared = Vector3.dot(residual, residual) - (normalProjection * normalProjection) / normalLengthSquared
                if (tangentialDistanceSquared < 1e-14) {
                    return bestUv
                }
            }
        }

        const iso = BsplineIsoProjection.refineBsplineSurfaceProjectionByIsoCurves(surface, point, bestUv, bestDistance, {
            precision,
            onTrace: options?.onIsoProjectionTrace
        })
        const resultUv = Math.sqrt(iso.distance) < Math.sqrt(bestDistance) ? iso.uv.slice(0, 2) : bestUv
        options?.onSurfaceProjectionTrace?.({
            extrema,
            newton,
            preIsoUv: bestUv,
            preIsoDistance: bestDistance,
            iso,
            resultUv
        })
        return resultUv
    }

    /**
     * Limits parameter-range extensions using the separation between opposing boundaries.
     *
     * A periodic or closed axis needs no extension. Coincident boundary samples also
     * suppress extension on an axis marked open in STEP. Otherwise cap the extension
     * at 5% of the domain length and, when measurable, half the parameter equivalent
     * of the minimum boundary separation.
     *
     * @param {object} surface B-spline surface descriptor.
     * @returns {number[]} Maximum U/V extrema extensions before point-precision resolution is applied.
     * @private
     */
    static #resolveSplineClosureGap(surface) {
        return [0, 1].map((axis) => {
            const domain = axis === 0 ? surface.uDomain : surface.vDomain
            const rangeDelta = Math.abs(domain[1] - domain[0]) / 20
            const periodic = axis === 0 ? surface.uPeriodic : surface.vPeriodic
            const closed = axis === 0 ? surface.uClosed : surface.vClosed
            if (periodic || closed) {
                return 0
            }

            const axisPoleCount = axis === 0 ? surface.controlPoints.length : (surface.controlPoints[0]?.length ?? 0)
            if (axisPoleCount < 3) {
                return rangeDelta
            }

            const degree = axis === 0 ? surface.uDegree : surface.vDegree
            const multiplicities = axis === 0 ? surface.uMultiplicities : surface.vMultiplicities
            const knotVector = axis === 0 ? surface.uKnotVector : surface.vKnotVector
            // Recover endpoint multiplicities from the expanded knot vector when the
            // descriptor omits the compact representation.
            const firstMultiplicity = multiplicities?.[0] ?? knotVector.filter((knot) => knot === knotVector[0]).length
            const lastMultiplicity =
                multiplicities?.[multiplicities.length - 1] ?? knotVector.filter((knot) => knot === knotVector.at(-1)).length
            const usesSurfaceValues =
                BsplineProjectionResolution.isSurfaceAxisRational(surface, axis) || firstMultiplicity !== degree + 1 || lastMultiplicity !== degree + 1
            let minimumBoundaryDistanceSquared = Infinity
            if (usesSurfaceValues) {
                const orthogonalKnots = (axis === 0 ? surface.vKnots : surface.uKnots) ?? [
                    ...new Set(axis === 0 ? surface.vKnotVector : surface.uKnotVector)
                ]
                const orthogonalParameters = [orthogonalKnots[0]]
                for (let knotIndex = 1; knotIndex < orthogonalKnots.length; knotIndex += 1) {
                    orthogonalParameters.push(0.5 * (orthogonalKnots[knotIndex - 1] + orthogonalKnots[knotIndex]))
                }
                for (const orthogonalParameter of orthogonalParameters) {
                    const firstUv = axis === 0 ? [domain[0], orthogonalParameter] : [orthogonalParameter, domain[0]]
                    const lastUv = axis === 0 ? [domain[1], orthogonalParameter] : [orthogonalParameter, domain[1]]
                    const firstPoint = CachedSurfaceEvaluation.evaluateCachedPoint(surface, firstUv, { clampUv: false })
                    const lastPoint = CachedSurfaceEvaluation.evaluateCachedPoint(surface, lastUv, { clampUv: false })
                    if (firstPoint && lastPoint) {
                        minimumBoundaryDistanceSquared = Math.min(minimumBoundaryDistanceSquared, GeometryMath.pointDistanceSquared(firstPoint, lastPoint))
                    }
                }
            } else {
                const orthogonalPoleCount = axis === 0 ? (surface.controlPoints[0]?.length ?? 0) : surface.controlPoints.length
                for (let orthogonalIndex = 0; orthogonalIndex < orthogonalPoleCount; orthogonalIndex += 1) {
                    const firstPoint = axis === 0 ? surface.controlPoints[0][orthogonalIndex] : surface.controlPoints[orthogonalIndex][0]
                    const lastPoint =
                        axis === 0
                            ? surface.controlPoints[surface.controlPoints.length - 1][orthogonalIndex]
                            : surface.controlPoints[orthogonalIndex][surface.controlPoints[orthogonalIndex].length - 1]
                    minimumBoundaryDistanceSquared = Math.min(minimumBoundaryDistanceSquared, GeometryMath.pointDistanceSquared(firstPoint, lastPoint))
                }
            }

            if (!Number.isFinite(minimumBoundaryDistanceSquared)) {
                return rangeDelta
            }
            if (minimumBoundaryDistanceSquared === 0) {
                return 0
            }
            const boundaryResolution = BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(
                surface,
                [(surface.uDomain[0] + surface.uDomain[1]) / 2, (surface.vDomain[0] + surface.vDomain[1]) / 2],
                Math.sqrt(minimumBoundaryDistanceSquared)
            )
            return Math.min(rangeDelta, 0.5 * boundaryResolution[axis])
        })
    }

    /**
     * Builds the exact rectangular surface lattice used by global point projection.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number} uStart U lower bound.
     * @param {number} uEnd U upper bound.
     * @param {number} uSampleCount U interval count.
     * @param {number} vStart V lower bound.
     * @param {number} vEnd V upper bound.
     * @param {number} vSampleCount V interval count.
     * @param {object} options Projection options.
     * @returns {{uParameters: number[], vParameters: number[], coarsePoints: number[][]}} Immutable coarse lattice data.
     * @private
     */
    static #buildBsplineSurfaceProjectionCoarseGrid(surface, uStart, uEnd, uSampleCount, vStart, vEnd, vSampleCount, options) {
        const uParameters = Array.from({ length: uSampleCount + 1 }, (_, uIndex) => GeometryMath.lerp(uStart, uEnd, uIndex / uSampleCount))
        const vParameters = Array.from({ length: vSampleCount + 1 }, (_, vIndex) => GeometryMath.lerp(vStart, vEnd, vIndex / vSampleCount))
        return {
            uParameters,
            vParameters,
            coarsePoints: evaluatePreparedBsplineSurfaceGridPoints(surface, uParameters, vParameters, { ...options, clampUv: false })
        }
    }
}
