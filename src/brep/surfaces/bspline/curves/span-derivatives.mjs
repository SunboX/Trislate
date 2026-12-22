import { BsplineSurfacePolynomial } from '../evaluation/surface-evaluation-polynomials.mjs'
import { resolveRationalBsplineCurveCacheDerivativeRows } from './curve-rational-derivative-conversion.mjs'

/** Evaluates span-local derivatives and maps control indices for periodic and rational curves. */
export class BsplineSpanDerivatives {
    // Synchronous Boehm knot-span reduction pole block; filled and consumed before each evaluation returns.
    static #poles = []

    /**
     * Applies local control point loading's pole wrapping, also used past nonperiodic trim bounds.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} index Unwrapped active-pole index.
     * @param {number} controlPointCount Curve pole count.
     * @returns {number} Pole-array index.
     * @internal
     */
    static resolveBsplineCurveControlPointIndex(curve, index, controlPointCount) {
        if (controlPointCount <= 0 || (curve?.periodic !== true && index < controlPointCount)) {
            return index
        }
        return ((index % controlPointCount) + controlPointCount) % controlPointCount
    }

    /**
     * Applies Boehm knot-span reduction and rational polynomial differentiation to the selected knot interval.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `weights`.
     * @param {number} degree Degree used by the operation.
     * @param {number} evaluatedParameter Evaluated parameter used by the operation.
     * @param {number} controlPointStart Control point start used by the operation.
     * @param {number[]} localKnots Local knots used by the operation.
     * @param {number} derivativeOrder Derivative order used by the operation.
     * @returns {number[][]|null} Newly owned Cartesian derivatives padded through `derivativeOrder`, or null when a pole is missing.
     */
    static evaluateCurveSpanDerivatives(curve, degree, evaluatedParameter, controlPointStart, localKnots, derivativeOrder) {
        const controlPointCount = curve.controlPoints.length
        const dimension = BsplineSpanDerivatives.shouldUseRationalBsplineCurveCache(curve, controlPointStart, degree, controlPointCount) ? 4 : 3
        // Bohm reduces the pole block in place; only the derivative vectors below escape.
        const poles = BsplineSurfacePolynomial.ensureScratch(BsplineSpanDerivatives.#poles, (degree + 1) * dimension)
        let poleOffset = 0
        for (let pointIndex = 0; pointIndex <= degree; pointIndex += 1) {
            const controlPointIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, controlPointStart + pointIndex, controlPointCount)
            const controlPoint = curve.controlPoints[controlPointIndex]
            if (!controlPoint) {
                return null
            }

            // The weight and depth are the values of `?? 1` and `?? 0`. Testing for a number first keeps a
            // double loaded from a holey array (one filled after `new Array(n)`) raw: the nullish test alone
            // compares the loaded hole-or-double with undefined and boxes every double.
            if (dimension === 4) {
                const storedWeight = curve.weights[controlPointIndex]
                const weight = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                poles[poleOffset] = controlPoint[0] * weight
                poles[poleOffset + 1] = controlPoint[1] * weight
                const depth = controlPoint[2]
                poles[poleOffset + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) * weight
                poles[poleOffset + 3] = weight
            } else {
                // Add positive zero when loading unweighted coordinates to normalize signed zero.
                poles[poleOffset] = controlPoint[0] + 0
                poles[poleOffset + 1] = controlPoint[1] + 0
                const depth = controlPoint[2]
                poles[poleOffset + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) + 0
            }
            poleOffset += dimension
        }

        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 3, degree))
        BsplineSurfacePolynomial.applyCacheBohm(evaluatedParameter, degree, maxDerivativeOrder, localKnots, dimension, poles)

        let resolvedDerivatives
        if (dimension === 4) {
            resolvedDerivatives = resolveRationalBsplineCurveCacheDerivativeRows(poles, 0, maxDerivativeOrder, Math.max(0, Math.min(Number(derivativeOrder) || 0, 3)))
        } else {
            resolvedDerivatives = []
            for (let order = 0; order <= maxDerivativeOrder; order += 1) {
                resolvedDerivatives.push(poles.slice(order * 3, order * 3 + 3))
            }
        }
        while (resolvedDerivatives.length <= derivativeOrder) {
            resolvedDerivatives.push([0, 0, 0])
        }
        return resolvedDerivatives
    }

    /**
     * Reports whether the active cached span has non-uniform weights.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} controlPointStart First active control-point index.
     * @param {number} degree B-spline degree.
     * @param {number} [controlPointCount=curve.controlPoints.length] Curve pole count.
     * @returns {boolean} Whether the span should be evaluated as rational.
     * @internal
     */
    static shouldUseRationalBsplineCurveCache(curve, controlPointStart, degree, controlPointCount = curve.controlPoints.length) {
        if (!Array.isArray(curve.weights)) {
            return false
        }

        const firstWeightIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, controlPointStart, controlPointCount)
        const firstWeight = curve.weights[firstWeightIndex] ?? 1
        for (let index = 1; index <= degree; index += 1) {
            const weightIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, controlPointStart + index, controlPointCount)
            if ((curve.weights[weightIndex] ?? 1) !== firstWeight) {
                return true
            }
        }
        return false
    }
}
