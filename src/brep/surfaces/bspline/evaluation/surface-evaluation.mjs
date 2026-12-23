import { BsplineSurfaceBasisCache } from './surface-evaluation-basis-cache.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { resolveBsplineSurfaceEvaluationContext } from './surface-evaluation-context.mjs'

/** Evaluates B-spline surface positions and derivatives using the retained adaptor state. */
export class BsplineSurface {
    /**
     * Evaluates one surface point and its normalized first-derivative normal.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {object} [options={}] Evaluation options.
     * @returns {{position: number[], normal: number[]}} Evaluated surface sample.
     */
    static evaluateSample(surface, uv, options = {}) {
        const state = BsplineSurface.evaluateDerivativeState(surface, uv, 1, options)
        const tangentU = state.tangentU
        const tangentV = state.tangentV
        const normal = Vector3.normalize(Vector3.cross(tangentU, tangentV))

        return {
            position: state.point,
            normal: GeometryMath.vectorLength(normal) > 1e-9 ? normal : [0, 0, 1]
        }
    }

    /**
     * Evaluates one tensor-product B-spline surface point.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {{clampUv?: boolean}} [options] Evaluation options.
     * @returns {number[]} Evaluated 3D point.
     * @internal
     */
    static evaluatePoint(surface, uv, options = {}) {
        const [u, v] = BsplineSurfaceBasisCache.resolveEvaluationUv(surface, uv, options.clampUv !== false)
        const uSpan = GeometryMath.findBsplineSpan(
            surface.uKnotVector,
            BsplineSurfaceBasisCache.resolveLastSpan(surface.uKnotVector, surface.uDegree),
            surface.uDegree,
            u
        )
        const vSpan = GeometryMath.findBsplineSpan(
            surface.vKnotVector,
            BsplineSurfaceBasisCache.resolveLastSpan(surface.vKnotVector, surface.vDegree),
            surface.vDegree,
            v
        )
        const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
        const uBasis = BsplineSurfaceBasisCache.resolveCachedBsplineBasisFunctions(surface, 'u', surface.uKnotVector, uSpan, u, surface.uDegree, surfaceContext)
        const vBasis = BsplineSurfaceBasisCache.resolveCachedBsplineBasisFunctions(surface, 'v', surface.vKnotVector, vSpan, v, surface.vDegree, surfaceContext)
        return BsplineSurface.#evaluateBsplineSurfacePointFromBasisState(surface, uSpan, vSpan, uBasis, vBasis, surfaceContext)
    }

    /**
     * Prepares one exact axis basis state for repeated tensor-grid point evaluation.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {'u'|'v'} axis Surface parameter axis.
     * @param {number} parameter Requested surface parameter.
     * @param {{clampUv?: boolean, surfaceContext?: object|null}} [options] Preparation options.
     * @returns {object} Prepared exact axis state with its reusable variable-axis cache.
     */
    static preparePointAxisState(surface, axis, parameter, options = {}) {
        const isU = axis === 'u'
        const domain = isU ? surface.uDomain : surface.vDomain
        const periodic = isU ? surface.uPeriodic : surface.vPeriodic
        const degree = isU ? surface.uDegree : surface.vDegree
        const knotVector = isU ? surface.uKnotVector : surface.vKnotVector
        const resolvedParameter = periodic
            ? BsplineSurfaceBasisCache.normalizePeriodicParameter(parameter, domain)
            : options.clampUv === false
              ? parameter
              : GeometryMath.clampToRange(parameter, domain)
        const span = GeometryMath.findBsplineSpan(knotVector, BsplineSurfaceBasisCache.resolveLastSpan(knotVector, degree), degree, resolvedParameter)
        const surfaceContext = Object.hasOwn(options, 'surfaceContext')
            ? options.surfaceContext
            : (resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null)
        const basisCache = surfaceContext?.resolveBasisCache(axis) ?? BsplineSurfaceBasisCache.resolveSurfaceBasisCache(surface, axis, 'basis')
        const variableAxis = isU ? 'v' : 'u'
        const variableBasisCache = surfaceContext?.resolveBasisCache(variableAxis) ?? BsplineSurfaceBasisCache.resolveSurfaceBasisCache(surface, variableAxis, 'basis')
        const basis = BsplineSurfaceBasisCache.resolveCachedBsplineBasisFunctions(surface, axis, knotVector, span, resolvedParameter, degree, surfaceContext, basisCache)
        return {
            basis,
            parameter: resolvedParameter,
            span,
            surfaceContext,
            variableBasisCache
        }
    }

    /**
     * Evaluates one surface point from prepared U and V axis states.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {{basis: number[], span: number, surfaceContext: object|null}} uState Prepared U-axis state.
     * @param {{basis: number[], span: number, surfaceContext: object|null}} vState Prepared V-axis state.
     * @returns {number[]} Evaluated 3D point.
     */
    static evaluatePointFromPreparedAxes(surface, uState, vState) {
        const surfaceContext = uState.surfaceContext ?? vState.surfaceContext
        return BsplineSurface.#evaluateBsplineSurfacePointFromBasisState(surface, uState.span, vState.span, uState.basis, vState.basis, surfaceContext)
    }

    /**
     * Evaluates one surface point while reusing an exact prepared fixed-axis state.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {'u'|'v'} fixedAxis Prepared surface axis.
     * @param {{basis: number[], span: number, surfaceContext: object|null}} fixedState Prepared fixed-axis state.
     * @param {number} variableParameter Parameter on the opposite axis.
     * @param {{clampUv?: boolean}} [options] Evaluation options.
     * @returns {number[]} Evaluated 3D point.
     */
    static evaluatePointFromPreparedFixedAxis(surface, fixedAxis, fixedState, variableParameter, options = {}) {
        const fixedU = fixedAxis === 'u'
        const variableAxis = fixedU ? 'v' : 'u'
        const variableDomain = fixedU ? surface.vDomain : surface.uDomain
        const variablePeriodic = fixedU ? surface.vPeriodic : surface.uPeriodic
        const variableDegree = fixedU ? surface.vDegree : surface.uDegree
        const variableKnotVector = fixedU ? surface.vKnotVector : surface.uKnotVector
        const parameter = variablePeriodic
            ? BsplineSurfaceBasisCache.normalizePeriodicParameter(variableParameter, variableDomain)
            : options.clampUv === false
              ? variableParameter
              : GeometryMath.clampToRange(variableParameter, variableDomain)
        const span = GeometryMath.findBsplineSpan(
            variableKnotVector,
            BsplineSurfaceBasisCache.resolveLastSpan(variableKnotVector, variableDegree),
            variableDegree,
            parameter
        )
        const basis = BsplineSurfaceBasisCache.resolveCachedBsplineBasisFunctions(
            surface,
            variableAxis,
            variableKnotVector,
            span,
            parameter,
            variableDegree,
            fixedState.surfaceContext,
            fixedState.variableBasisCache
        )
        return fixedU
            ? BsplineSurface.#evaluateBsplineSurfacePointFromBasisState(surface, fixedState.span, span, fixedState.basis, basis, fixedState.surfaceContext)
            : BsplineSurface.#evaluateBsplineSurfacePointFromBasisState(surface, span, fixedState.span, basis, fixedState.basis, fixedState.surfaceContext)
    }

    /**
     * Evaluates one tensor-product B-spline surface point and its first partial derivatives exactly from
     * the active basis-function derivatives.
     *
     * Reusing the exact tensor-product basis derivatives keeps the boundary projector on the same
     * derivative field the surface adaptor uses instead of reintroducing finite-difference
     * noise during closest-point refinement on the compact rational cap family.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {number} [derivativeOrder=1] Highest partial-derivative order to evaluate.
     * @param {{clampUv?: boolean}} [options] Evaluation options.
     * @returns {{point: number[], tangentU: number[], tangentV: number[], secondU: number[], crossDerivative: number[], secondV: number[]}} Evaluated derivative state.
     * @internal
     */
    static evaluateDerivativeState(surface, uv, derivativeOrder = 1, options = {}) {
        const [u, v] = BsplineSurfaceBasisCache.resolveEvaluationUv(surface, uv, options.clampUv !== false)
        const uSpan = GeometryMath.findBsplineSpan(
            surface.uKnotVector,
            BsplineSurfaceBasisCache.resolveLastSpan(surface.uKnotVector, surface.uDegree),
            surface.uDegree,
            u
        )
        const vSpan = GeometryMath.findBsplineSpan(
            surface.vKnotVector,
            BsplineSurfaceBasisCache.resolveLastSpan(surface.vKnotVector, surface.vDegree),
            surface.vDegree,
            v
        )
        const maxUDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 2, surface.uDegree))
        const maxVDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 2, surface.vDegree))
        const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
        const uBasisDerivatives =
            maxUDerivativeOrder > 0
                ? BsplineSurfaceBasisCache.resolveCachedBsplineBasisFunctionDerivatives(
                      surface,
                      'u',
                      surface.uKnotVector,
                      uSpan,
                      u,
                      surface.uDegree,
                      maxUDerivativeOrder,
                      surfaceContext
                  )
                : [BsplineSurfaceBasisCache.resolveCachedBsplineBasisFunctions(surface, 'u', surface.uKnotVector, uSpan, u, surface.uDegree, surfaceContext)]
        const vBasisDerivatives =
            maxVDerivativeOrder > 0
                ? BsplineSurfaceBasisCache.resolveCachedBsplineBasisFunctionDerivatives(
                      surface,
                      'v',
                      surface.vKnotVector,
                      vSpan,
                      v,
                      surface.vDegree,
                      maxVDerivativeOrder,
                      surfaceContext
                  )
                : [BsplineSurfaceBasisCache.resolveCachedBsplineBasisFunctions(surface, 'v', surface.vKnotVector, vSpan, v, surface.vDegree, surfaceContext)]
        const vDerivativeStride = maxVDerivativeOrder + 1
        const derivativeSums =
            surfaceContext?.resolveDerivativeSumWorkspace(maxUDerivativeOrder, maxVDerivativeOrder) ??
            new Array((maxUDerivativeOrder + 1) * vDerivativeStride * 4).fill(0)
        if (surfaceContext) {
            const controlBlock = surfaceContext.resolveActiveControlBlock(uSpan, vSpan)
            const values = controlBlock.values
            const weights = controlBlock.weights
            const valid = controlBlock.valid
            let controlIndex = 0
            for (let uIndex = 0; uIndex <= surface.uDegree; uIndex += 1) {
                for (let vIndex = 0; vIndex <= surface.vDegree; vIndex += 1) {
                    if (valid[controlIndex] !== 0) {
                        const valueOffset = controlIndex * 3
                        // `?? 1` with a number tested first, which keeps a double from a holey weight array raw.
                        const storedWeight = weights?.[controlIndex]
                        const weight = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                        for (let uOrder = 0; uOrder <= maxUDerivativeOrder; uOrder += 1) {
                            for (let vOrder = 0; vOrder <= maxVDerivativeOrder; vOrder += 1) {
                                const basis = uBasisDerivatives[uOrder][uIndex] * vBasisDerivatives[vOrder][vIndex]
                                const offset = (uOrder * vDerivativeStride + vOrder) * 4
                                derivativeSums[offset] += values[valueOffset] * weight * basis
                                derivativeSums[offset + 1] += values[valueOffset + 1] * weight * basis
                                derivativeSums[offset + 2] += values[valueOffset + 2] * weight * basis
                                derivativeSums[offset + 3] += weight * basis
                            }
                        }
                    }
                    controlIndex += 1
                }
            }
        } else {
            for (let uIndex = 0; uIndex <= surface.uDegree; uIndex += 1) {
                const rowIndex = BsplineSurfaceBasisCache.resolveControlIndex(
                    uSpan - surface.uDegree + uIndex,
                    surface.controlPoints.length,
                    surface.uPeriodic
                )
                for (let vIndex = 0; vIndex <= surface.vDegree; vIndex += 1) {
                    const columnIndex = BsplineSurfaceBasisCache.resolveControlIndex(
                        vSpan - surface.vDegree + vIndex,
                        surface.controlPoints[rowIndex]?.length ?? 0,
                        surface.vPeriodic
                    )
                    const point = surface.controlPoints[rowIndex]?.[columnIndex]
                    if (!point) {
                        continue
                    }

                    // `?? 1` with a number tested first, which keeps a double from a holey weight row raw.
                    const storedWeight = surface.weights?.[rowIndex]?.[columnIndex]
                    const weight = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                    for (let uOrder = 0; uOrder <= maxUDerivativeOrder; uOrder += 1) {
                        for (let vOrder = 0; vOrder <= maxVDerivativeOrder; vOrder += 1) {
                            const basis = uBasisDerivatives[uOrder][uIndex] * vBasisDerivatives[vOrder][vIndex]
                            const offset = (uOrder * vDerivativeStride + vOrder) * 4
                            derivativeSums[offset] += point[0] * weight * basis
                            derivativeSums[offset + 1] += point[1] * weight * basis
                            derivativeSums[offset + 2] += point[2] * weight * basis
                            derivativeSums[offset + 3] += weight * basis
                        }
                    }
                }
            }
        }

        const d00 = 0
        const d10 = vDerivativeStride * 4
        const d01 = 4
        const d20 = 2 * vDerivativeStride * 4
        const d11 = (vDerivativeStride + 1) * 4
        const d02 = 8
        if (!surface.weights) {
            return {
                point: [derivativeSums[d00], derivativeSums[d00 + 1], derivativeSums[d00 + 2]],
                tangentU: maxUDerivativeOrder >= 1 ? [derivativeSums[d10], derivativeSums[d10 + 1], derivativeSums[d10 + 2]] : [0, 0, 0],
                tangentV: maxVDerivativeOrder >= 1 ? [derivativeSums[d01], derivativeSums[d01 + 1], derivativeSums[d01 + 2]] : [0, 0, 0],
                secondU: maxUDerivativeOrder >= 2 ? [derivativeSums[d20], derivativeSums[d20 + 1], derivativeSums[d20 + 2]] : [0, 0, 0],
                crossDerivative:
                    maxUDerivativeOrder >= 1 && maxVDerivativeOrder >= 1
                        ? [derivativeSums[d11], derivativeSums[d11 + 1], derivativeSums[d11 + 2]]
                        : [0, 0, 0],
                secondV: maxVDerivativeOrder >= 2 ? [derivativeSums[d02], derivativeSums[d02 + 1], derivativeSums[d02 + 2]] : [0, 0, 0]
            }
        }

        const denominator = Math.abs(derivativeSums[d00 + 3]) > 1e-12 ? derivativeSums[d00 + 3] : 1
        const point = [derivativeSums[d00] / denominator, derivativeSums[d00 + 1] / denominator, derivativeSums[d00 + 2] / denominator]
        const tangentU =
            maxUDerivativeOrder >= 1
                ? [
                      (derivativeSums[d10] - derivativeSums[d10 + 3] * point[0]) / denominator,
                      (derivativeSums[d10 + 1] - derivativeSums[d10 + 3] * point[1]) / denominator,
                      (derivativeSums[d10 + 2] - derivativeSums[d10 + 3] * point[2]) / denominator
                  ]
                : [0, 0, 0]
        const tangentV =
            maxVDerivativeOrder >= 1
                ? [
                      (derivativeSums[d01] - derivativeSums[d01 + 3] * point[0]) / denominator,
                      (derivativeSums[d01 + 1] - derivativeSums[d01 + 3] * point[1]) / denominator,
                      (derivativeSums[d01 + 2] - derivativeSums[d01 + 3] * point[2]) / denominator
                  ]
                : [0, 0, 0]
        const secondU =
            maxUDerivativeOrder >= 2
                ? [
                      (derivativeSums[d20] - 2 * derivativeSums[d10 + 3] * tangentU[0] - derivativeSums[d20 + 3] * point[0]) / denominator,
                      (derivativeSums[d20 + 1] - 2 * derivativeSums[d10 + 3] * tangentU[1] - derivativeSums[d20 + 3] * point[1]) / denominator,
                      (derivativeSums[d20 + 2] - 2 * derivativeSums[d10 + 3] * tangentU[2] - derivativeSums[d20 + 3] * point[2]) / denominator
                  ]
                : [0, 0, 0]
        const crossDerivative =
            maxUDerivativeOrder >= 1 && maxVDerivativeOrder >= 1
                ? [
                      (derivativeSums[d11] -
                          derivativeSums[d10 + 3] * tangentV[0] -
                          derivativeSums[d01 + 3] * tangentU[0] -
                          derivativeSums[d11 + 3] * point[0]) /
                          denominator,
                      (derivativeSums[d11 + 1] -
                          derivativeSums[d10 + 3] * tangentV[1] -
                          derivativeSums[d01 + 3] * tangentU[1] -
                          derivativeSums[d11 + 3] * point[1]) /
                          denominator,
                      (derivativeSums[d11 + 2] -
                          derivativeSums[d10 + 3] * tangentV[2] -
                          derivativeSums[d01 + 3] * tangentU[2] -
                          derivativeSums[d11 + 3] * point[2]) /
                          denominator
                  ]
                : [0, 0, 0]
        const secondV =
            maxVDerivativeOrder >= 2
                ? [
                      (derivativeSums[d02] - 2 * derivativeSums[d01 + 3] * tangentV[0] - derivativeSums[d02 + 3] * point[0]) / denominator,
                      (derivativeSums[d02 + 1] - 2 * derivativeSums[d01 + 3] * tangentV[1] - derivativeSums[d02 + 3] * point[1]) / denominator,
                      (derivativeSums[d02 + 2] - 2 * derivativeSums[d01 + 3] * tangentV[2] - derivativeSums[d02 + 3] * point[2]) / denominator
                  ]
                : [0, 0, 0]

        return {
            point,
            tangentU,
            tangentV,
            secondU,
            crossDerivative,
            secondV
        }
    }

    /**
     * Evaluates one point from resolved spans, exact basis arrays, and an optional compiled context.
     *
     * @param {object} surface Tensor-product surface with rows along U and columns along V.
     * @param {number[][][]} surface.controlPoints XYZ control net. Missing rows or poles contribute nothing.
     * @param {number[][]|null} [surface.weights] Rational weights parallel to the poles. Missing weights default to one.
     * @param {number} surface.uDegree Polynomial degree along U.
     * @param {number} surface.vDegree Polynomial degree along V.
     * @param {boolean} [surface.uPeriodic] Whether to wrap row indices.
     * @param {boolean} [surface.vPeriodic] Whether to wrap column indices within their row.
     * @param {number} uSpan U knot span index.
     * @param {number} vSpan V knot span index.
     * @param {number[]} uBasis Active U basis values.
     * @param {number[]} vBasis Active V basis values.
     * @param {ReturnType<import('./surface-evaluation-context.mjs').BsplineSurfaceEvaluationContext['resolveSurface']>|null} surfaceContext
     *     Optional operation-scoped cache of active control blocks.
     * @returns {number[]} Evaluated 3D point.
     * @private
     */
    static #evaluateBsplineSurfacePointFromBasisState(surface, uSpan, vSpan, uBasis, vBasis, surfaceContext) {
        if (surfaceContext) {
            return BsplineSurface.#evaluateBsplineSurfacePointFromControlBlock(surface, uBasis, vBasis, surfaceContext.resolveActiveControlBlock(uSpan, vSpan))
        }

        const { controlPoints, weights, uDegree, vDegree, uPeriodic, vPeriodic } = surface
        const firstRow = uSpan - uDegree
        const firstColumn = vSpan - vDegree
        let pointX = 0
        let pointY = 0
        let pointZ = 0

        if (!weights) {
            for (let uIndex = 0; uIndex <= uDegree; uIndex += 1) {
                const row = controlPoints[BsplineSurfaceBasisCache.resolveControlIndex(firstRow + uIndex, controlPoints.length, uPeriodic)]
                if (!row) {
                    continue
                }
                const uBasisValue = uBasis[uIndex]
                for (let vIndex = 0; vIndex <= vDegree; vIndex += 1) {
                    const columnIndex = BsplineSurfaceBasisCache.resolveControlIndex(firstColumn + vIndex, row.length, vPeriodic)
                    const point = row[columnIndex]
                    if (!point) {
                        continue
                    }

                    const basis = uBasisValue * vBasis[vIndex]
                    pointX += point[0] * basis
                    pointY += point[1] * basis
                    pointZ += point[2] * basis
                }
            }

            return [pointX, pointY, pointZ]
        }

        let weightedDenominator = 0
        for (let uIndex = 0; uIndex <= uDegree; uIndex += 1) {
            const rowIndex = BsplineSurfaceBasisCache.resolveControlIndex(firstRow + uIndex, controlPoints.length, uPeriodic)
            const row = controlPoints[rowIndex]
            if (!row) {
                continue
            }
            const weightRow = weights[rowIndex]
            const uBasisValue = uBasis[uIndex]
            for (let vIndex = 0; vIndex <= vDegree; vIndex += 1) {
                const columnIndex = BsplineSurfaceBasisCache.resolveControlIndex(firstColumn + vIndex, row.length, vPeriodic)
                const point = row[columnIndex]
                if (!point) {
                    continue
                }

                // `?? 1` with a number tested first, which keeps a double from a holey weight row raw.
                const storedWeight = weightRow?.[columnIndex]
                const weight = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                const basis = uBasisValue * vBasis[vIndex] * weight
                pointX += point[0] * basis
                pointY += point[1] * basis
                pointZ += point[2] * basis
                weightedDenominator += basis
            }
        }

        const denominator = Math.abs(weightedDenominator) > 1e-12 ? weightedDenominator : 1
        return [pointX / denominator, pointY / denominator, pointZ / denominator]
    }

    /**
     * Evaluates one point from a context-compiled active control block.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uBasis Active U basis values.
     * @param {number[]} vBasis Active V basis values.
     * @param {{complete: boolean, values: number[], weights: number[]|null, valid: Uint8Array}} controlBlock Compiled U-outer/V-inner controls.
     * @returns {number[]} Evaluated 3D point.
     * @private
     */
    static #evaluateBsplineSurfacePointFromControlBlock(surface, uBasis, vBasis, controlBlock) {
        const values = controlBlock.values
        const weights = controlBlock.weights
        let pointX = 0
        let pointY = 0
        let pointZ = 0

        if (controlBlock.complete) {
            if (!weights) {
                return BsplineSurface.#evaluateCompleteUnweightedBsplineSurfacePointFromControlBlock(
                    surface.uDegree,
                    surface.vDegree,
                    uBasis,
                    vBasis,
                    values
                )
            }

            let controlIndex = 0
            let weightedDenominator = 0
            for (let uIndex = 0; uIndex <= surface.uDegree; uIndex += 1) {
                const uBasisValue = uBasis[uIndex]
                for (let vIndex = 0; vIndex <= surface.vDegree; vIndex += 1) {
                    const valueOffset = controlIndex * 3
                    const basis = uBasisValue * vBasis[vIndex] * weights[controlIndex]
                    pointX += values[valueOffset] * basis
                    pointY += values[valueOffset + 1] * basis
                    pointZ += values[valueOffset + 2] * basis
                    weightedDenominator += basis
                    controlIndex += 1
                }
            }

            const denominator = Math.abs(weightedDenominator) > 1e-12 ? weightedDenominator : 1
            return [pointX / denominator, pointY / denominator, pointZ / denominator]
        }

        const valid = controlBlock.valid
        let controlIndex = 0

        if (!surface.weights) {
            for (let uIndex = 0; uIndex <= surface.uDegree; uIndex += 1) {
                for (let vIndex = 0; vIndex <= surface.vDegree; vIndex += 1) {
                    if (valid[controlIndex] !== 0) {
                        const valueOffset = controlIndex * 3
                        const basis = uBasis[uIndex] * vBasis[vIndex]
                        pointX += values[valueOffset] * basis
                        pointY += values[valueOffset + 1] * basis
                        pointZ += values[valueOffset + 2] * basis
                    }
                    controlIndex += 1
                }
            }
            return [pointX, pointY, pointZ]
        }

        let weightedDenominator = 0
        for (let uIndex = 0; uIndex <= surface.uDegree; uIndex += 1) {
            for (let vIndex = 0; vIndex <= surface.vDegree; vIndex += 1) {
                if (valid[controlIndex] !== 0) {
                    const valueOffset = controlIndex * 3
                    const basis = uBasis[uIndex] * vBasis[vIndex] * weights[controlIndex]
                    pointX += values[valueOffset] * basis
                    pointY += values[valueOffset + 1] * basis
                    pointZ += values[valueOffset + 2] * basis
                    weightedDenominator += basis
                }
                controlIndex += 1
            }
        }

        const denominator = Math.abs(weightedDenominator) > 1e-12 ? weightedDenominator : 1
        return [pointX / denominator, pointY / denominator, pointZ / denominator]
    }

    /**
     * Evaluates one complete non-rational compiled control block in exact U-outer/V-inner order.
     *
     * @param {number} uDegree U-axis surface degree.
     * @param {number} vDegree V-axis surface degree.
     * @param {number[]} uBasis Active U basis values.
     * @param {number[]} vBasis Active V basis values.
     * @param {number[]} values Flat U-outer/V-inner control coordinates.
     * @returns {number[]} Evaluated 3D point.
     * @private
     */
    static #evaluateCompleteUnweightedBsplineSurfacePointFromControlBlock(uDegree, vDegree, uBasis, vBasis, values) {
        let pointX = 0
        let pointY = 0
        let pointZ = 0
        let controlIndex = 0
        if (vDegree === 1) {
            for (let uIndex = 0; uIndex <= uDegree; uIndex += 1) {
                const uBasisValue = uBasis[uIndex]
                let valueOffset = controlIndex * 3
                const firstBasis = uBasisValue * vBasis[0]
                pointX += values[valueOffset] * firstBasis
                pointY += values[valueOffset + 1] * firstBasis
                pointZ += values[valueOffset + 2] * firstBasis
                controlIndex += 1

                valueOffset = controlIndex * 3
                const secondBasis = uBasisValue * vBasis[1]
                pointX += values[valueOffset] * secondBasis
                pointY += values[valueOffset + 1] * secondBasis
                pointZ += values[valueOffset + 2] * secondBasis
                controlIndex += 1
            }
            return [pointX, pointY, pointZ]
        }

        if (uDegree === 1) {
            let uBasisValue = uBasis[0]
            for (let vIndex = 0; vIndex <= vDegree; vIndex += 1) {
                const valueOffset = controlIndex * 3
                const basis = uBasisValue * vBasis[vIndex]
                pointX += values[valueOffset] * basis
                pointY += values[valueOffset + 1] * basis
                pointZ += values[valueOffset + 2] * basis
                controlIndex += 1
            }

            uBasisValue = uBasis[1]
            for (let vIndex = 0; vIndex <= vDegree; vIndex += 1) {
                const valueOffset = controlIndex * 3
                const basis = uBasisValue * vBasis[vIndex]
                pointX += values[valueOffset] * basis
                pointY += values[valueOffset + 1] * basis
                pointZ += values[valueOffset + 2] * basis
                controlIndex += 1
            }
            return [pointX, pointY, pointZ]
        }

        for (let uIndex = 0; uIndex <= uDegree; uIndex += 1) {
            const uBasisValue = uBasis[uIndex]
            for (let vIndex = 0; vIndex <= vDegree; vIndex += 1) {
                const valueOffset = controlIndex * 3
                const basis = uBasisValue * vBasis[vIndex]
                pointX += values[valueOffset] * basis
                pointY += values[valueOffset + 1] * basis
                pointZ += values[valueOffset + 2] * basis
                controlIndex += 1
            }
        }
        return [pointX, pointY, pointZ]
    }
}

/**
 * Evaluates one ordered Cartesian grid of B-spline surface parameters.
 *
 * @param {object} surface B-spline surface descriptor.
 * @param {number[]} uParameters Ordered U parameters.
 * @param {number[]} vParameters Ordered V parameters.
 * @param {{clampUv?: boolean}} [options] Evaluation options.
 * @returns {number[][]} Flat U-outer/V-inner surface points.
 */
export function evaluatePreparedBsplineSurfaceGridPoints(surface, uParameters, vParameters, options = {}) {
    const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
    const preparedOptions = {
        ...options,
        surfaceContext
    }
    const uStates = uParameters.map((parameter) => BsplineSurface.preparePointAxisState(surface, 'u', parameter, preparedOptions))
    const vStates = vParameters.map((parameter) => BsplineSurface.preparePointAxisState(surface, 'v', parameter, preparedOptions))
    const points = new Array(uStates.length * vStates.length)
    let pointIndex = 0
    for (const uState of uStates) {
        for (const vState of vStates) {
            points[pointIndex] = BsplineSurface.evaluatePointFromPreparedAxes(surface, uState, vState)
            pointIndex += 1
        }
    }
    return points
}
