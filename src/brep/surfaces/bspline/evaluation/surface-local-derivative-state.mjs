import { BsplineSurfaceBasisCache } from './surface-evaluation-basis-cache.mjs'
import { BsplineSurfacePolynomial } from './surface-evaluation-polynomials.mjs'

/** Evaluates a B-spline surface and its first two derivatives directly on a local patch. */
export class LocalSurfaceDerivatives {
    static #NO_OPTIONS = Object.freeze({})
    // Synchronous work storage for the local pole lattice and both knot windows. No evaluator
    // re-enters between loading and consuming them, so results never depend on prior contents.
    static #poles = []
    static #firstKnots = []
    static #secondKnots = []

    /**
     * Evaluates a B-spline surface through first or second order.
     *
     * Use one-sided derivatives at exact parameter boundaries.
     * That path performs the two tensor directions in degree order with in-place Bohm conversions;
     * it is arithmetically distinct from both basis summation and the span-center adaptor cache.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {{clampUv?: boolean, derivativeOrder?: 0|1|2, uSpan?: number, vSpan?: number}} [options] Evaluation options; second derivative is the default.
     * @returns {{point: number[], tangentU?: number[], tangentV?: number[], secondU?: number[], crossDerivative?: number[], secondV?: number[]}|null} State, or `null` when unsupported; point evaluation returns only the point and first derivative leaves second derivatives zero.
     */
    static evaluate(surface, uv, options = LocalSurfaceDerivatives.#NO_OPTIONS) {
        if (!Array.isArray(surface?.controlPoints) || surface.controlPoints.length === 0) {
            return null
        }

        const clampUv = options.clampUv !== false
        const u = BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.uPeriodic, surface.uDomain, uv[0], clampUv)
        const v = BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.vPeriodic, surface.vDomain, uv[1], clampUv)
        const uSpan = options.uSpan ?? BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, surface.uDegree, u)
        const vSpan = options.vSpan ?? BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, surface.vDegree, v)
        if (uSpan === null || vSpan === null) {
            return null
        }

        const uDegree = surface.uDegree
        const vDegree = surface.vDegree
        const uStart = uSpan - uDegree
        const vStart = vSpan - vDegree
        const uCount = surface.controlPoints.length
        const vCount = surface.controlPoints[0]?.length ?? 0
        if (
            uStart < 0 ||
            vStart < 0 ||
            (!surface.uPeriodic && uStart + uDegree >= uCount) ||
            (!surface.vPeriodic && vStart + vDegree >= vCount)
        ) {
            return null
        }

        const evaluatesUFirst = uDegree <= vDegree
        const dimension = surface.weights ? 4 : 3
        const firstDegree = evaluatesUFirst ? uDegree : vDegree
        const secondDegree = evaluatesUFirst ? vDegree : uDegree
        const firstParameter = evaluatesUFirst ? u : v
        const secondParameter = evaluatesUFirst ? v : u
        const firstKnots = BsplineSurfacePolynomial.copyCacheKnots(
            evaluatesUFirst ? surface.uKnotVector : surface.vKnotVector,
            evaluatesUFirst ? uSpan : vSpan,
            firstDegree,
            BsplineSurfacePolynomial.ensureScratch(LocalSurfaceDerivatives.#firstKnots, 2 * firstDegree)
        )
        const secondKnots = BsplineSurfacePolynomial.copyCacheKnots(
            evaluatesUFirst ? surface.vKnotVector : surface.uKnotVector,
            evaluatesUFirst ? vSpan : uSpan,
            secondDegree,
            BsplineSurfacePolynomial.ensureScratch(LocalSurfaceDerivatives.#secondKnots, 2 * secondDegree)
        )
        // With both degrees positive every derivative row read below lies inside the
        // (firstDegree + 1) x (secondDegree + 1) lattice. A degree-zero first axis keeps an
        // exact-length array, so its out-of-lattice slices retain their shortened results.
        const poleCount = (firstDegree + 1) * (secondDegree + 1) * dimension
        const poles = firstDegree >= 1 ? BsplineSurfacePolynomial.ensureScratch(LocalSurfaceDerivatives.#poles, poleCount) : []
        let poleIndex = 0
        for (let firstIndex = 0; firstIndex <= firstDegree; firstIndex += 1) {
            for (let secondIndex = 0; secondIndex <= secondDegree; secondIndex += 1) {
                const uIndex = BsplineSurfaceBasisCache.resolveControlIndex(
                    uStart + (evaluatesUFirst ? firstIndex : secondIndex),
                    uCount,
                    surface.uPeriodic
                )
                const vIndex = BsplineSurfaceBasisCache.resolveControlIndex(
                    vStart + (evaluatesUFirst ? secondIndex : firstIndex),
                    vCount,
                    surface.vPeriodic
                )
                const point = surface.controlPoints[uIndex]?.[vIndex]
                if (!point) {
                    return null
                }
                // `?? 1` with a number tested first, which keeps a double from a holey weight row raw.
                const storedWeight = surface.weights?.[uIndex]?.[vIndex]
                const weight = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                poles[poleIndex] = point[0] * weight
                poles[poleIndex + 1] = point[1] * weight
                poles[poleIndex + 2] = point[2] * weight
                if (dimension === 4) {
                    poles[poleIndex + 3] = weight
                }
                poleIndex += dimension
            }
        }

        const secondBlockSize = dimension * (secondDegree + 1)
        if (options.derivativeOrder === 0) {
            // Evaluate the surface point in homogeneous coordinates first.
            // Reduce along both axes, then divide each component by the weight.
            BsplineSurfacePolynomial.applyEvaluationAtOffset(firstParameter, firstDegree, firstKnots, secondBlockSize, poles, 0)
            BsplineSurfacePolynomial.applyEvaluationAtOffset(secondParameter, secondDegree, secondKnots, dimension, poles, 0)
            const weight = dimension === 4 ? poles[3] : 1
            return { point: [poles[0] / weight, poles[1] / weight, poles[2] / weight] }
        }
        const derivativeOrder = options?.derivativeOrder === 1 ? 1 : 2
        BsplineSurfacePolynomial.applyCacheBohm(firstParameter, firstDegree, derivativeOrder, firstKnots, secondBlockSize, poles)
        BsplineSurfacePolynomial.applyCacheBohmAtOffset(secondParameter, secondDegree, derivativeOrder, secondKnots, dimension, poles, 0)
        if (derivativeOrder === 1) {
            // First-order B-spline surface evaluation evaluates the first-axis derivative row without differentiating it
            // in the second axis. This also retains knot span lookup's knot-side choice.
            BsplineSurfacePolynomial.applyEvaluationAtOffset(secondParameter, secondDegree, secondKnots, dimension, poles, secondBlockSize)
        } else {
            BsplineSurfacePolynomial.applyCacheBohmAtOffset(secondParameter, secondDegree, 1, secondKnots, dimension, poles, secondBlockSize)
            if (firstDegree > 1) {
                BsplineSurfacePolynomial.applyEvaluationAtOffset(secondParameter, secondDegree, secondKnots, dimension, poles, secondBlockSize * 2)
            }
        }

        if (derivativeOrder === 1) {
            return LocalSurfaceDerivatives.#resolveFirstDerivativeState(poles, dimension, secondBlockSize, evaluatesUFirst)
        }

        const mixedOffset = (secondDegree + 2) * dimension
        const tangentUOffset = evaluatesUFirst ? secondBlockSize : dimension
        const tangentVOffset = evaluatesUFirst ? dimension : secondBlockSize
        const secondUOffset = evaluatesUFirst ? secondBlockSize * 2 : dimension * 2
        const secondVOffset = evaluatesUFirst ? dimension * 2 : secondBlockSize * 2
        if (dimension === 4 && firstDegree >= 1) {
            // A degree of one or less contributes the zero homogeneous second derivative.
            return LocalSurfaceDerivatives.#resolveRationalState(
                poles,
                tangentUOffset,
                tangentVOffset,
                uDegree <= 1 ? -1 : secondUOffset,
                mixedOffset,
                vDegree <= 1 ? -1 : secondVOffset,
                evaluatesUFirst
            )
        }
        // Independent slices clamp at the exact lattice length, as on the original exact pole array.
        const zeroDerivative = new Array(dimension).fill(0)
        const homogeneousState = {
            point: poles.slice(0, Math.min(dimension, poleCount)),
            tangentU: poles.slice(tangentUOffset, Math.min(tangentUOffset + dimension, poleCount)),
            tangentV: poles.slice(tangentVOffset, Math.min(tangentVOffset + dimension, poleCount)),
            secondU: uDegree <= 1 ? zeroDerivative : poles.slice(secondUOffset, Math.min(secondUOffset + dimension, poleCount)),
            crossDerivative: poles.slice(mixedOffset, Math.min(mixedOffset + dimension, poleCount)),
            secondV: vDegree <= 1 ? zeroDerivative : poles.slice(secondVOffset, Math.min(secondVOffset + dimension, poleCount))
        }

        return dimension === 4 ? LocalSurfaceDerivatives.#resolveRationalTupleState(homogeneousState, evaluatesUFirst) : homogeneousState
    }

    /**
     * Retains only the first derivative reductions requested by first-order B-spline surface evaluation.
     * Point/first derivatives keep the same ordered reciprocal operations, while
     * the existing first derivative contract retains independently owned zero second derivatives.
     * @param {number[]} poles In-place Bohm result; a degenerate lattice has its exact length.
     * @param {number} dimension Cartesian or homogeneous component count.
     * @param {number} rowStride Second-axis coefficient stride.
     * @param {boolean} uFirst Whether the first reduction follows U.
     * @returns {{point: number[], tangentU: number[], tangentV: number[], secondU: number[], crossDerivative: number[], secondV: number[]}} Independent first derivative fields and zero second-derivative placeholders.
     */
    static #resolveFirstDerivativeState(poles, dimension, rowStride, uFirst) {
        const uOffset = uFirst ? rowStride : dimension
        const vOffset = uFirst ? dimension : rowStride
        const point = poles.slice(0, 3)
        const tangentU = poles.slice(uOffset, uOffset + 3)
        const tangentV = poles.slice(vOffset, vOffset + 3)
        if (dimension === 4) {
            const inverse = 1 / poles[3]
            for (let axis = 0; axis < 3; axis++) {
                point[axis] = point[axis] * inverse
            }
            const weightU = poles[uOffset + 3],
                weightV = poles[vOffset + 3]
            for (let axis = 0; axis < 3; axis++) {
                tangentU[axis] = (tangentU[axis] - weightU * point[axis]) * inverse
            }
            for (let axis = 0; axis < 3; axis++) {
                tangentV[axis] = (tangentV[axis] - weightV * point[axis]) * inverse
            }
        }
        return { point, tangentU, tangentV, secondU: [0, 0, 0], crossDerivative: [0, 0, 0], secondV: [0, 0, 0] }
    }

    /**
     * Converts complete homogeneous second derivative rows of the local Bohm lattice through the rational quotient rules.
     * This is {@link LocalSurfaceDerivatives.#resolveRationalTupleState} read in place: each result
     * component uses the same subtraction order and single reciprocal multiplication.
     * @param {number[]} poles Homogeneous lattice after the second derivative Bohm reductions.
     * @param {number} tangentUOffset First scalar of the homogeneous U derivative.
     * @param {number} tangentVOffset First scalar of the homogeneous V derivative.
     * @param {number} secondUOffset First scalar of the second U derivative, or -1 for the zero derivative of a degree-one axis.
     * @param {number} mixedOffset First scalar of the mixed derivative.
     * @param {number} secondVOffset First scalar of the second V derivative, or -1 for the zero derivative of a degree-one axis.
     * @param {boolean} evaluatesUFirst Whether local evaluation stores the U derivative rows first.
     * @returns {{point: number[], tangentU: number[], tangentV: number[], secondU: number[], crossDerivative: number[], secondV: number[]}} Euclidean second derivative state.
     */
    static #resolveRationalState(poles, tangentUOffset, tangentVOffset, secondUOffset, mixedOffset, secondVOffset, evaluatesUFirst) {
        // The algorithm uses the actual reciprocal, without a model-precision weight floor.
        const inverse = 1 / poles[3]
        const point = [poles[0] * inverse, poles[1] * inverse, poles[2] * inverse]
        const weightU = poles[tangentUOffset + 3]
        const weightV = poles[tangentVOffset + 3]
        const tangentU = [
            (poles[tangentUOffset] - weightU * point[0]) * inverse,
            (poles[tangentUOffset + 1] - weightU * point[1]) * inverse,
            (poles[tangentUOffset + 2] - weightU * point[2]) * inverse
        ]
        const tangentV = [
            (poles[tangentVOffset] - weightV * point[0]) * inverse,
            (poles[tangentVOffset + 1] - weightV * point[1]) * inverse,
            (poles[tangentVOffset + 2] - weightV * point[2]) * inverse
        ]
        const secondU = LocalSurfaceDerivatives.#rationalSecond(poles, secondUOffset, point, weightU, tangentU, inverse)
        const firstTangent = evaluatesUFirst ? tangentU : tangentV
        const secondTangent = evaluatesUFirst ? tangentV : tangentU
        const firstWeightDerivative = evaluatesUFirst ? weightU : weightV
        const secondWeightDerivative = evaluatesUFirst ? weightV : weightU
        const mixedWeight = poles[mixedOffset + 3]
        const crossDerivative = [0, 0, 0]
        for (let axis = 0; axis < 3; axis++) {
            crossDerivative[axis] =
                (poles[mixedOffset + axis] -
                    mixedWeight * point[axis] -
                    firstWeightDerivative * secondTangent[axis] -
                    secondWeightDerivative * firstTangent[axis]) *
                inverse
        }
        const secondV = LocalSurfaceDerivatives.#rationalSecond(poles, secondVOffset, point, weightV, tangentV, inverse)
        return { point, tangentU, tangentV, secondU, crossDerivative, secondV }
    }

    /**
     * Applies rational surface differentiation's pure second-derivative quotient on one axis.
     * @param {number[]} poles Homogeneous lattice after the second derivative Bohm reductions.
     * @param {number} offset First scalar of the homogeneous second derivative, or -1 for positive zeros.
     * @param {number[]} point Euclidean point.
     * @param {number} weightDerivative Homogeneous weight of the first derivative on this axis.
     * @param {number[]} tangent Euclidean first derivative on this axis.
     * @param {number} inverse Reciprocal of the homogeneous point weight.
     * @returns {number[]} Newly owned Euclidean second derivative.
     */
    static #rationalSecond(poles, offset, point, weightDerivative, tangent, inverse) {
        const weight = offset < 0 ? 0 : poles[offset + 3]
        const result = [0, 0, 0]
        for (let axis = 0; axis < 3; axis++) {
            const value = offset < 0 ? 0 : poles[offset + axis]
            result[axis] = (value - weight * point[axis] - 2 * weightDerivative * tangent[axis]) * inverse
        }
        return result
    }

    /**
     * Converts homogeneous local B-spline surface derivatives through the rational quotient rules.
     *
     * @param {{point: number[], tangentU: number[], tangentV: number[], secondU: number[], crossDerivative: number[], secondV: number[]}} state Homogeneous second derivative state.
     * @param {boolean} evaluatesUFirst Whether local evaluation stores the U derivative rows first.
     * @returns {{point: number[], tangentU: number[], tangentV: number[], secondU: number[], crossDerivative: number[], secondV: number[]}|null} Euclidean second derivative state.
     */
    static #resolveRationalTupleState(state, evaluatesUFirst) {
        const denominator = state.point[3]
        // The algorithm uses the actual reciprocal, without a model-precision weight floor.
        // Positive constructor weights below 1e-12 are valid homogeneous data.

        // Rational surface differentiation subtracts increasing-order quotient terms before applying
        // one reciprocal. Reassociation or individual division changes boundary Newton steps.
        const inverse = 1 / denominator
        const point = state.point.slice(0, 3).map((value) => value * inverse)
        const tangentU = state.tangentU.slice(0, 3).map((value, axis) => (value - state.tangentU[3] * point[axis]) * inverse)
        const tangentV = state.tangentV.slice(0, 3).map((value, axis) => (value - state.tangentV[3] * point[axis]) * inverse)
        const secondU = state.secondU
            .slice(0, 3)
            .map((value, axis) => (value - state.secondU[3] * point[axis] - 2 * state.tangentU[3] * tangentU[axis]) * inverse)
        const firstTangent = evaluatesUFirst ? tangentU : tangentV
        const secondTangent = evaluatesUFirst ? tangentV : tangentU
        const firstWeightDerivative = evaluatesUFirst ? state.tangentU[3] : state.tangentV[3]
        const secondWeightDerivative = evaluatesUFirst ? state.tangentV[3] : state.tangentU[3]
        const crossDerivative = state.crossDerivative
            .slice(0, 3)
            .map(
                (value, axis) =>
                    (value -
                        state.crossDerivative[3] * point[axis] -
                        firstWeightDerivative * secondTangent[axis] -
                        secondWeightDerivative * firstTangent[axis]) *
                    inverse
            )
        const secondV = state.secondV
            .slice(0, 3)
            .map((value, axis) => (value - state.secondV[3] * point[axis] - 2 * state.tangentV[3] * tangentV[axis]) * inverse)

        return { point, tangentU, tangentV, secondU, crossDerivative, secondV }
    }
}
