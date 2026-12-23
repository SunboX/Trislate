import { BsplineKnotInsertion } from '../../../curves/bspline-knots.mjs'
import { StepGeometryScope } from '../../analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineSurface } from '../evaluation/surface-evaluation.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { resolveBsplineSurfaceEvaluationContext } from '../evaluation/surface-evaluation-context.mjs'
import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { CachedSurfaceEvaluation } from '../evaluation/surface-evaluation-cache.mjs'
import { BsplineIsoProjection } from './surface-iso-curve-projection.mjs'
import { copyDerivativeState } from '../adaptors/surface-adaptor.mjs'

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

// Synchronous de Boor work buffer. Every slot used by one extraction is written before it is
// read, and the buffer is consumed before the function returns.
let latticeScratch = new Float64Array(256)

/**
 * Returns the shared lattice buffer with at least the requested number of doubles.
 * @param {number} length Required number of components.
 * @returns {Float64Array} Scratch storage whose first `length` entries the caller overwrites.
 */
function resolveLatticeScratch(length) {
    if (latticeScratch.length < length) {
        latticeScratch = new Float64Array(Math.max(length, latticeScratch.length * 2))
    }
    return latticeScratch
}

/**
 * Extracts every pole of a surface isocurve in one de Boor evaluation along the fixed axis.
 * Each variable-axis pole occupies independent components of the same de Boor work buffer.
 * Locating the span and forming the blend scales once preserves scalar arithmetic while avoiding
 * rebuilding a complete fixed-axis curve for every output pole.
 * @param {object} surface B-spline support.
 * @param {0|1} fixedAxis Fixed surface axis.
 * @param {number} fixedValue Exact fixed parameter, including extrapolation.
 * @returns {{degree: number, knotVector: number[], poles: number[][], weights: number[]|null, periodic: boolean}|null} Extracted iso curve.
 */
export function evaluateBsplineIsoLattice(surface, fixedAxis, fixedValue) {
    const controlPoints = surface?.controlPoints ?? []
    const uCount = controlPoints.length
    const vCount = controlPoints[0]?.length ?? 0
    const fixedDegree = fixedAxis === 0 ? Number(surface?.uDegree) || 0 : Number(surface?.vDegree) || 0
    const variableDegree = fixedAxis === 0 ? Number(surface?.vDegree) || 0 : Number(surface?.uDegree) || 0
    const fixedKnotVector = fixedAxis === 0 ? (surface?.uKnotVector ?? []) : (surface?.vKnotVector ?? [])
    const variableKnotVector = fixedAxis === 0 ? (surface?.vKnotVector ?? []) : (surface?.uKnotVector ?? [])
    const fixedCount = fixedAxis === 0 ? uCount : vCount
    const variableCount = fixedAxis === 0 ? vCount : uCount
    const fixedPeriodic = fixedAxis === 0 ? surface.uPeriodic === true : surface.vPeriodic === true
    const variablePeriodic = fixedAxis === 0 ? surface.vPeriodic === true : surface.uPeriodic === true
    if (
        fixedDegree <= 0 ||
        variableDegree <= 0 ||
        // When the knot multiplicities close a period, wrapped pole indices can fill all
        // degree + 1 evaluation slots from fewer distinct poles.
        fixedCount < (fixedPeriodic ? 2 : fixedDegree + 1) ||
        variableCount < (variablePeriodic ? 2 : variableDegree + 1) ||
        fixedKnotVector.length < fixedCount + fixedDegree + 1 ||
        variableKnotVector.length < variableCount + variableDegree + 1
    ) {
        return null
    }
    for (let fixedIndex = 0; fixedIndex < fixedCount; fixedIndex += 1) {
        for (let variableIndex = 0; variableIndex < variableCount; variableIndex += 1) {
            const pole = fixedAxis === 0 ? controlPoints[fixedIndex]?.[variableIndex] : controlPoints[variableIndex]?.[fixedIndex]
            if (!Array.isArray(pole)) {
                return null
            }
        }
    }
    const fixedCurve = {
        degree: fixedDegree,
        // Span lookup only needs the length of the control net along the fixed axis.
        controlPoints: fixedAxis === 0 ? controlPoints : controlPoints[0],
        knotVector: fixedKnotVector,
        periodic: fixedPeriodic,
        domain: fixedAxis === 0 ? surface.uDomain : surface.vDomain
    }
    const { evaluatedParameter, controlPointStart, localKnots } = BsplineCurve.prepareEvaluation(fixedCurve, fixedValue, {
        clampParameter: false,
        locateParameter: true
    })
    const rational = Array.isArray(surface.weights)
    const dimension = rational ? 4 : 3
    const stride = variableCount * dimension
    const localPoles = resolveLatticeScratch((fixedDegree + 1) * stride)
    for (let localIndex = 0; localIndex <= fixedDegree; localIndex += 1) {
        const unwrappedIndex = controlPointStart + localIndex
        const fixedIndex = fixedPeriodic ? ((unwrappedIndex % fixedCount) + fixedCount) % fixedCount : unwrappedIndex
        for (let variableIndex = 0; variableIndex < variableCount; variableIndex += 1) {
            const u = fixedAxis === 0 ? fixedIndex : variableIndex
            const v = fixedAxis === 0 ? variableIndex : fixedIndex
            const pole = controlPoints[u][v]
            const weight = rational ? BsplineProjectionResolution.resolveSurfaceWeight(surface, u, v) : 1
            const offset = localIndex * stride + variableIndex * dimension
            localPoles[offset] = pole[0] * weight
            localPoles[offset + 1] = pole[1] * weight
            // Check for a numeric Z first to avoid boxing doubles when the pole array contains holes.
            const depth = pole[2]
            localPoles[offset + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) * weight
            if (rational) {
                localPoles[offset + 3] = weight
            }
        }
    }
    let remainingPoleCount = fixedDegree + 1
    for (let step = -1; step < fixedDegree - 1; step += 1) {
        remainingPoleCount -= 1
        let upperKnotIndex = fixedDegree - 1
        let lowerKnotIndex = step
        for (let poleIndex = 0; poleIndex < remainingPoleCount; poleIndex += 1) {
            upperKnotIndex += 1
            lowerKnotIndex += 1
            const denominator = localKnots[upperKnotIndex] - localKnots[lowerKnotIndex]
            const firstScale = denominator === 0 ? 0 : (localKnots[upperKnotIndex] - evaluatedParameter) / denominator
            const secondScale = 1 - firstScale
            const offset = poleIndex * stride
            for (let component = 0; component < stride; component += 1) {
                localPoles[offset + component] *= firstScale
                localPoles[offset + component] += secondScale * localPoles[offset + stride + component]
            }
        }
    }
    const poles = []
    const weights = rational ? [] : null
    for (let variableIndex = 0; variableIndex < variableCount; variableIndex += 1) {
        const offset = variableIndex * dimension
        const weight = rational ? localPoles[offset + 3] : 1
        if (rational && Math.abs(weight) <= 1e-18) {
            return null
        }
        poles.push([localPoles[offset] / weight, localPoles[offset + 1] / weight, localPoles[offset + 2] / weight])
        if (rational) {
            weights.push(weight)
        }
    }
    return {
        degree: variableDegree,
        knotVector: variableKnotVector,
        poles,
        // A common weight cancels after converting the poles to Cartesian coordinates.
        // Keep weights only if an adjacent pair differs by more than the smallest positive
        // normal double. Retaining constant weights would change rounding in the derivative bound.
        weights: weights?.some((weight, index) => index > 0 && Math.abs(weight - weights[index - 1]) > 2.2250738585072014e-308)
            ? weights
            : null,
        periodic: variablePeriodic
    }
}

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
