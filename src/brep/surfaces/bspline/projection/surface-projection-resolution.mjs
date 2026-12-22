import { BsplineKnotInsertion } from '../../../curves/bspline-knot-insertion.mjs'
import { StepGeometryScope } from '../../analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineSurface } from '../evaluation/surface-evaluation.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { resolveBsplineSurfaceEvaluationContext } from '../evaluation/surface-evaluation-context.mjs'

/** Converts model-space tolerances to B-spline parameter intervals. */
export class BsplineProjectionResolution {
    static #bsplineSurfaceAxisDerivativeBounds = new WeakMap()

    /**
     * Determines how far the Newton search may extend beyond the surface's parameter bounds.
     *
     * Use derivative bounds from the full control net to convert 3D precision into U and V
     * tolerances. If either bound is unavailable, estimate both from the tangent lengths
     * at the current parameter, limiting each extension to one parameter unit.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Current UV parameters.
     * @param {number} [precision=1e-7] 3D projection precision.
     * @returns {number[]} Parameter tolerances in U, V order.
     * @internal
     */
    static resolveSurfaceCurveProjectionTolerance(surface, uv, precision = 1e-7) {
        const projectionPrecision = Number.isFinite(Number(precision)) && Number(precision) > 0 ? Number(precision) : 1e-7
        // Resolve both bounds together so mutable surfaces need only one pass per axis.
        const uBound = BsplineProjectionResolution.#resolveBsplineSurfaceAxisDerivativeBound(surface, 0)
        const vBound = BsplineProjectionResolution.#resolveBsplineSurfaceAxisDerivativeBound(surface, 1)
        if (uBound > 0 && vBound > 0) {
            return [projectionPrecision * (1 / uBound), projectionPrecision * (1 / vBound)]
        }

        const state = BsplineSurface.evaluateDerivativeState(surface, uv, 1)
        const uMagnitude = Math.max(GeometryMath.vectorLength(state.tangentU), projectionPrecision)
        const vMagnitude = Math.max(GeometryMath.vectorLength(state.tangentV), projectionPrecision)

        return [projectionPrecision / uMagnitude, projectionPrecision / vMagnitude]
    }

    /**
     * Resolves the 3D projection precision used by the ordered pcurve projector.
     *
     * @param {{precision?: number}|null} options Projection options.
     * @returns {number} Positive 3D precision.
     * @internal
     */
    static resolveProjectionPrecision(options) {
        const precision = Number(options?.precision)
        return Number.isFinite(precision) && precision > 0 ? precision : 1e-7
    }

    /**
     * Converts a spatial tolerance to a parameter increment along one surface axis.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} axis Surface axis, `0` for U and `1` for V.
     * @param {number} tolerance3d Requested 3D tolerance.
     * @returns {number} Parameter resolution, or zero when either axis lacks a positive derivative bound.
     * @internal
     */
    static resolveSurfaceAxisResolution(surface, axis, tolerance3d) {
        const maxDerivative = BsplineProjectionResolution.#resolveBsplineSurfaceAxisDerivativeBound(surface, axis)
        // Multiply by the parameter increment for one unit of distance. Dividing
        // directly changes rounding and can shift the starting grid for the extrema search.
        return maxDerivative > 0 && BsplineProjectionResolution.#resolveBsplineSurfaceAxisDerivativeBound(surface, axis === 0 ? 1 : 0) > 0
            ? tolerance3d * (1 / maxDerivative)
            : 0
    }

    /**
     * Reports whether one surface axis has varying rational weights.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} axis Surface axis.
     * @returns {boolean} Whether the derivative bound on this axis must account for rational weights.
     * @internal
     */
    static isSurfaceAxisRational(surface, axis) {
        const weights = surface?.weights
        if (!Array.isArray(weights) || weights.length === 0) {
            return false
        }

        const uCount = weights.length
        const vCount = weights[0]?.length ?? 0
        // The control net is indexed by U row and V column. For a fixed U, compare
        // weights in neighboring columns. For a fixed V, compare neighboring rows.
        if (axis === 0) {
            for (let uIndex = 0; uIndex < uCount; uIndex += 1) {
                for (let vIndex = 1; vIndex < vCount; vIndex += 1) {
                    if (
                        Math.abs(
                            BsplineProjectionResolution.resolveSurfaceWeight(surface, uIndex, vIndex) - BsplineProjectionResolution.resolveSurfaceWeight(surface, uIndex, vIndex - 1)
                        ) > BsplineKnotInsertion.knotComparisonEpsilon(BsplineProjectionResolution.resolveSurfaceWeight(surface, uIndex, vIndex - 1))
                    ) {
                        return true
                    }
                }
            }
            return false
        }

        for (let vIndex = 0; vIndex < vCount; vIndex += 1) {
            for (let uIndex = 1; uIndex < uCount; uIndex += 1) {
                if (
                    Math.abs(BsplineProjectionResolution.resolveSurfaceWeight(surface, uIndex, vIndex) - BsplineProjectionResolution.resolveSurfaceWeight(surface, uIndex - 1, vIndex)) >
                    BsplineKnotInsertion.knotComparisonEpsilon(BsplineProjectionResolution.resolveSurfaceWeight(surface, uIndex - 1, vIndex))
                ) {
                    return true
                }
            }
        }
        return false
    }

    /**
     * Resolves one rational surface weight with periodic-style modulo indexing.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number} uIndex U pole index.
     * @param {number} vIndex V pole index.
     * @returns {number} Finite surface weight, defaulting to one for absent or invalid entries.
     * @internal
     */
    static resolveSurfaceWeight(surface, uIndex, vIndex) {
        const weights = surface?.weights
        const uCount = weights?.length ?? 0
        const vCount = weights?.[0]?.length ?? 0
        if (!Array.isArray(weights) || uCount === 0 || vCount === 0) {
            return 1
        }

        const weight = weights[BsplineProjectionResolution.#moduloIndex(uIndex, uCount)]?.[BsplineProjectionResolution.#moduloIndex(vIndex, vCount)]
        return Number.isFinite(weight) ? weight : 1
    }

    /**
     * Computes L1 distance between two 3D points.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} L1 coordinate distance.
     * @internal
     */
    static resolvePointL1Distance(first, second) {
        return (
            Math.abs((first?.[0] ?? 0) - (second?.[0] ?? 0)) +
            Math.abs((first?.[1] ?? 0) - (second?.[1] ?? 0)) +
            Math.abs((first?.[2] ?? 0) - (second?.[2] ?? 0))
        )
    }

    /**
     * Applies the final ordered boundary snap after the projector solve converges.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Solved UV coordinates inside the extended box.
     * @param {number[]} tolerance Parameter tolerances in U, V order.
     * @returns {number[]} Snapped UV coordinates inside the true surface domain.
     * @internal
     */
    static snapSurfaceCurveProjectionUvToBounds(surface, uv, tolerance) {
        const snappedUv = uv.slice()

        for (const [axis, domain, axisTolerance] of [
            [0, surface.uDomain, tolerance[0]],
            [1, surface.vDomain, tolerance[1]]
        ]) {
            if (snappedUv[axis] > domain[0] - axisTolerance && snappedUv[axis] < domain[0]) {
                snappedUv[axis] = domain[0]
            } else if (snappedUv[axis] > domain[1] && snappedUv[axis] < domain[1] + axisTolerance) {
                snappedUv[axis] = domain[1]
            } else {
                snappedUv[axis] = GeometryMath.clampToRange(snappedUv[axis], domain)
            }
        }

        return snappedUv
    }

    /**
     * Reuses one immutable surface-axis derivative bound across projection tolerance requests.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} axis Surface axis, `0` for U and `1` for V.
     * @returns {number} Upper bound on the partial derivative for this axis, or zero when unavailable.
     * @private
     */
    static #resolveBsplineSurfaceAxisDerivativeBound(surface, axis) {
        // Cache a bound only while the STEP operation or synchronous evaluation context
        // guarantees read-only geometry. Recompute it for other callers.
        const owner = StepGeometryScope.descriptorOwner(surface) ?? resolveBsplineSurfaceEvaluationContext(surface)
        if (!owner) {
            return BsplineProjectionResolution.#computeBsplineSurfaceAxisDerivativeBound(surface, axis)
        }

        let retained = BsplineProjectionResolution.#bsplineSurfaceAxisDerivativeBounds.get(surface)
        if (!retained || retained.owner !== owner) {
            retained = { owner, bounds: [undefined, undefined] }
            BsplineProjectionResolution.#bsplineSurfaceAxisDerivativeBounds.set(surface, retained)
        }
        if (retained.bounds[axis] === undefined) {
            retained.bounds[axis] = BsplineProjectionResolution.#computeBsplineSurfaceAxisDerivativeBound(surface, axis)
        }
        return retained.bounds[axis]
    }

    /**
     * Bounds one surface partial derivative using weighted differences between adjacent control points.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} axis Surface axis, `0` for U and `1` for V.
     * @returns {number} Upper bound on the partial derivative for this axis, or zero when unavailable.
     * @private
     */
    static #computeBsplineSurfaceAxisDerivativeBound(surface, axis) {
        const controlPoints = surface?.controlPoints ?? []
        const uCount = controlPoints.length
        const vCount = controlPoints[0]?.length ?? 0
        const degree = axis === 0 ? Number(surface?.uDegree) || 0 : Number(surface?.vDegree) || 0
        const knotVector = axis === 0 ? (surface?.uKnotVector ?? []) : (surface?.vKnotVector ?? [])
        const poleCount = axis === 0 ? uCount : vCount
        const otherPoleCount = axis === 0 ? vCount : uCount
        // Periodic knot sequences include extra spans. Walk the expanded range
        // and wrap pole indices modulo the stored control net on each axis.
        const flatPoleCount = knotVector.length - degree - 1
        const otherDegree = axis === 0 ? Number(surface?.vDegree) || 0 : Number(surface?.uDegree) || 0
        const otherKnotVector = axis === 0 ? (surface?.vKnotVector ?? []) : (surface?.uKnotVector ?? [])
        const otherFlatPoleCount = otherKnotVector.length - otherDegree - 1
        if (degree <= 0 || poleCount < 2 || otherPoleCount < 1 || knotVector.length < poleCount + degree + 1) {
            return 0
        }

        const rational = BsplineProjectionResolution.isSurfaceAxisRational(surface, axis)
        const minimumWeight = rational ? BsplineProjectionResolution.#resolveBsplineSurfaceMinimumWeight(surface) : 1
        if (rational && minimumWeight <= 0) {
            return 0
        }

        let maxDerivative = 0
        for (let poleIndex = 1; poleIndex < flatPoleCount; poleIndex += 1) {
            const knotDelta = knotVector[poleIndex + degree] - knotVector[poleIndex]
            if (!Number.isFinite(knotDelta) || !(knotDelta > 0)) {
                continue
            }
            const inverseKnotDelta = 1 / knotDelta

            for (let otherIndex = 0; otherIndex < otherFlatPoleCount; otherIndex += 1) {
                const derivative = rational
                    ? BsplineProjectionResolution.#resolveRationalBsplineSurfaceAxisDerivativeBoundAt(surface, axis, poleIndex, otherIndex, inverseKnotDelta)
                    : BsplineProjectionResolution.#resolveNonRationalBsplineSurfaceAxisDerivativeBoundAt(surface, axis, poleIndex, otherIndex, inverseKnotDelta)
                maxDerivative = Math.max(maxDerivative, derivative)
            }
        }

        if (rational) {
            maxDerivative /= minimumWeight
        }
        maxDerivative *= degree
        maxDerivative *= Math.SQRT2

        return maxDerivative > 0 ? maxDerivative : 0
    }

    /**
     * Resolves the minimum finite rational surface weight.
     *
     * @param {object} surface B-spline surface descriptor.
     * @returns {number} Minimum positive finite weight, or zero if none exists.
     * @private
     */
    static #resolveBsplineSurfaceMinimumWeight(surface) {
        let minimumWeight = Infinity
        for (const row of surface?.weights ?? []) {
            for (const weight of row ?? []) {
                if (Number.isFinite(weight) && weight > 0) {
                    minimumWeight = Math.min(minimumWeight, weight)
                }
            }
        }
        return Number.isFinite(minimumWeight) ? minimumWeight : 0
    }

    /**
     * Resolves one non-rational adjacent-pole derivative bound contribution.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} axis Surface axis.
     * @param {number} poleIndex Current pole index along `axis`.
     * @param {number} otherIndex Pole index on the opposite axis.
     * @param {number} inverseKnotDelta Reciprocal knot interval.
     * @returns {number} L1 derivative bound contribution.
     * @private
     */
    static #resolveNonRationalBsplineSurfaceAxisDerivativeBoundAt(surface, axis, poleIndex, otherIndex, inverseKnotDelta) {
        const currentPoint =
            axis === 0
                ? BsplineProjectionResolution.#resolveBsplineSurfaceControlPoint(surface, poleIndex, otherIndex)
                : BsplineProjectionResolution.#resolveBsplineSurfaceControlPoint(surface, otherIndex, poleIndex)
        const previousPoint =
            axis === 0
                ? BsplineProjectionResolution.#resolveBsplineSurfaceControlPoint(surface, poleIndex - 1, otherIndex)
                : BsplineProjectionResolution.#resolveBsplineSurfaceControlPoint(surface, otherIndex, poleIndex - 1)

        return BsplineProjectionResolution.resolvePointL1Distance(currentPoint, previousPoint) * Math.abs(inverseKnotDelta)
    }

    /**
     * Resolves one rational adjacent-pole derivative bound contribution.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} axis Surface axis.
     * @param {number} poleIndex Current pole index along `axis`.
     * @param {number} otherIndex Pole index on the opposite axis.
     * @param {number} inverseKnotDelta Reciprocal knot interval.
     * @returns {number} L1 derivative bound contribution.
     * @private
     */
    static #resolveRationalBsplineSurfaceAxisDerivativeBoundAt(surface, axis, poleIndex, otherIndex, inverseKnotDelta) {
        const degreeU = Number(surface?.uDegree) || 0
        const degreeV = Number(surface?.vDegree) || 0
        const uCount = surface?.controlPoints?.length ?? 0
        const vCount = surface?.controlPoints?.[0]?.length ?? 0
        const uFlatCount = (surface?.uKnotVector?.length ?? 0) - degreeU - 1
        const vFlatCount = (surface?.vKnotVector?.length ?? 0) - degreeV - 1
        const currentU = axis === 0 ? poleIndex : otherIndex
        const currentV = axis === 0 ? otherIndex : poleIndex
        const previousU = axis === 0 ? poleIndex - 1 : otherIndex
        const previousV = axis === 0 ? otherIndex : poleIndex - 1
        const currentPoint = BsplineProjectionResolution.#resolveBsplineSurfaceControlPoint(surface, currentU, currentV)
        const previousPoint = BsplineProjectionResolution.#resolveBsplineSurfaceControlPoint(surface, previousU, previousV)
        const currentWeight = BsplineProjectionResolution.resolveSurfaceWeight(surface, currentU, currentV)
        const previousWeight = BsplineProjectionResolution.resolveSurfaceWeight(surface, previousU, previousV)
        if (axis === 1) {
            const vNumber = poleIndex + 1
            const uNumber = otherIndex + 1
            const vLowerNumber = Math.max(vNumber - (degreeV + 1), 1)
            const vUpperNumber = Math.min(vNumber + 2 * degreeV + 1, vFlatCount)
            const uLowerNumber = Math.max(uNumber - (degreeU + 1), 1)
            const uUpperNumber = Math.min(uNumber + 2 * degreeU + 1, uFlatCount)
            let maximum = 0

            // The V derivative uses a transposed support neighborhood. The U loop selects
            // the pole column and the V loop selects the row. Wrap each index by its destination
            // dimension, since the two counts can differ on a rectangular control net.
            for (let candidateUNumber = uLowerNumber; candidateUNumber <= uUpperNumber; candidateUNumber += 1) {
                const candidateV = (candidateUNumber - 1) % vCount
                for (let candidateVNumber = vLowerNumber; candidateVNumber <= vUpperNumber; candidateVNumber += 1) {
                    const candidateU = (candidateVNumber - 1) % uCount
                    const point = BsplineProjectionResolution.#resolveBsplineSurfaceControlPoint(surface, candidateU, candidateV)
                    let value = 0
                    for (let component = 0; component < 3; component += 1) {
                        value += Math.abs(
                            (point[component] - currentPoint[component]) * currentWeight -
                                (point[component] - previousPoint[component]) * previousWeight
                        )
                    }
                    maximum = Math.max(maximum, value * Math.abs(inverseKnotDelta))
                }
            }

            return maximum
        }

        // Include the pole one position before the degree-wide neighborhood on each axis.
        // Omitting that pole can underestimate the rational derivative bound and shift
        // the extrema search grid when the domain is extended.
        const uLower = Math.max(currentU - degreeU - 1, 0)
        const uUpper = Math.min(currentU + 2 * degreeU + 1, uFlatCount - 1)
        const vLower = Math.max(currentV - degreeV - 1, 0)
        const vUpper = Math.min(currentV + 2 * degreeV + 1, vFlatCount - 1)
        let maximum = 0

        for (let uIndex = uLower; uIndex <= uUpper; uIndex += 1) {
            for (let vIndex = vLower; vIndex <= vUpper; vIndex += 1) {
                const point = BsplineProjectionResolution.#resolveBsplineSurfaceControlPoint(surface, uIndex, vIndex)
                let value = 0
                for (let component = 0; component < 3; component += 1) {
                    value += Math.abs(
                        (point[component] - currentPoint[component]) * currentWeight -
                            (point[component] - previousPoint[component]) * previousWeight
                    )
                }
                maximum = Math.max(maximum, value * Math.abs(inverseKnotDelta))
            }
        }

        return maximum
    }

    /**
     * Resolves one surface control point with periodic-style modulo indexing.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number} uIndex U pole index.
     * @param {number} vIndex V pole index.
     * @returns {number[]} Control point.
     * @private
     */
    static #resolveBsplineSurfaceControlPoint(surface, uIndex, vIndex) {
        const controlPoints = surface?.controlPoints ?? []
        const uCount = controlPoints.length
        const vCount = controlPoints[0]?.length ?? 0
        if (uCount === 0 || vCount === 0) {
            return [0, 0, 0]
        }

        return controlPoints[BsplineProjectionResolution.#moduloIndex(uIndex, uCount)]?.[BsplineProjectionResolution.#moduloIndex(vIndex, vCount)] ?? [0, 0, 0]
    }

    /**
     * Wraps an index into a positive array range.
     *
     * @param {number} index Raw index.
     * @param {number} count Array size.
     * @returns {number} Wrapped index.
     * @private
     */
    static #moduloIndex(index, count) {
        return ((index % count) + count) % count
    }
}
