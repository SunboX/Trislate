import { BsplineKnotInsertion } from '../../../curves/bspline-knots.mjs'
import { BsplineSurfacePolynomial } from '../evaluation/surface-evaluation-polynomials.mjs'

/**
 * Selects a curve span using curve span cache parameters validity for one adaptor lifetime.
 * A valid previous span is retained even when a fresh knot lookup would choose a
 * different span near a knot. The caller owns the state for one synchronous adaptor.
 * @param {object} curve B-spline curve descriptor.
 * @param {number} parameter Normalized curve parameter.
 * @param {{span: number|null}} state Operation-local previously used span.
 * @param {number} degree B-spline degree.
 * @returns {number|null} Retained or newly located span.
 */
export function resolveAdaptorCacheSpan(curve, parameter, state, degree) {
    const knots = curve.knotVector, min = degree, max = knots.length - degree - 2
    const span = state.span
    if (span !== null && span !== undefined) {
        const delta = parameter - knots[span], length = knots[span + 1] - knots[span]
        if (!((delta < 0 && span !== min) || (delta >= length && span !== max))) {
            if (
                span === max ||
                BsplineKnotInsertion.exceedsKnotEpsilon(Math.abs(delta - length), parameter, knots[max + 1])
            ) {
                return span
            }
        }
    }
    const next = BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter)
    state.span = next
    return next
}

/** Resolves local curve parameters and derivative spans at adaptor boundaries. */
export class BsplineAdaptorBoundary {
    // Synchronous work storage for flat-only descriptors: compact knots and multiplicities are
    // rebuilt into these arrays on every boundary query and read before the query returns.
    // Entries at and beyond the count reported by #compactData are stale and never read.
    static #scratchKnots = []
    static #scratchMultiplicities = []
    // Stands in for a compact list without any knot, so index reads yield undefined like a fresh array.
    static #noValues = Object.freeze([])
    // Arrays selected by the latest #compactData call: the descriptor's own arrays or the scratch pair.
    static #compactKnots = BsplineAdaptorBoundary.#noValues
    static #compactMultiplicities = BsplineAdaptorBoundary.#noValues

    /**
     * Applies curve endpoint test, knot lookup and local point evaluation
     * and expanded knot index. U knot span lookup gives the first/last compact knots priority
     * before its tolerance scan; multiple knots may all fall inside position tolerance.
     * The final spline evaluation setup check relocates an index outside the natural flat range.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `degree`, `periodic`, `knots`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number[]|undefined} bounds Input bounds supplying `includes`.
     * @param {number} [boundaryParameter] Boundary parameter used by the operation.
     * @returns {{ span: unknown, parameter: unknown }|null} B-spline adaptor boundary state, or null when unavailable.
     */
    static resolveBsplineAdaptorBoundaryState(curve, parameter, bounds, boundaryParameter = parameter) {
        if (!Array.isArray(bounds) || !bounds.includes(boundaryParameter)) {
            return null
        }
        const flat = curve.knotVector
        let spanParameter = boundaryParameter
        if (curve.periodic === true && Number.isFinite(spanParameter)) {
            const first = flat[curve.degree],
                last = flat[flat.length - curve.degree - 1]
            const period = last - first
            if (period > 0) {
                while (spanParameter > last) {
                    spanParameter -= period
                }
                while (spanParameter < first) {
                    spanParameter += period
                }
            }
        }
        const normalized = BsplineAdaptorBoundary.normalizeBsplineCurveLocalParameter(curve, boundaryParameter)
        // Curve position tolerance = parameter tolerance / 2.
        const tolerance = 5e-10
        const firstKnot = curve.knots?.[0] ?? (curve.periodic === true ? flat[curve.degree] : flat[0])
        const lastKnot = curve.knots?.at(-1) ?? (curve.periodic === true ? flat[flat.length - curve.degree - 1] : flat.at(-1))
        // U knot span lookup prioritizes the first/last compact knots. Their expanded knot index maps to
        // the end of that flat group (or its predecessor for the upper trim).
        // An upper trim near the first compact knot yields an invalid supplied
        // index, so spline evaluation setup relocates it in the natural flat range.
        if (Math.abs(spanParameter - firstKnot) <= tolerance) {
            const span = boundaryParameter === bounds[0] ? BsplineAdaptorBoundary.#lastIndexOf(flat, firstKnot) : -1
            return BsplineAdaptorBoundary.#prepareBoundaryState(curve, span, normalized)
        }
        if (Math.abs(spanParameter - lastKnot) <= tolerance) {
            const span =
                boundaryParameter === bounds[0] ? BsplineAdaptorBoundary.#lastIndexOf(flat, lastKnot) : BsplineAdaptorBoundary.#indexOf(flat, lastKnot) - 1
            return BsplineAdaptorBoundary.#prepareBoundaryState(curve, span, normalized)
        }
        // The compact arrays may be shared scratch storage; nothing below re-enters this method.
        const knotCount = BsplineAdaptorBoundary.#compactData(curve)
        const knots = BsplineAdaptorBoundary.#compactKnots
        const multiplicities = BsplineAdaptorBoundary.#compactMultiplicities
        const lastCompactKnot = knots[knotCount - 1]
        let from, to
        if (Math.abs(spanParameter - knots[0]) <= tolerance) {
            from = to = 1
        } else if (Math.abs(spanParameter - lastCompactKnot) <= tolerance) {
            from = to = knotCount
        } else if (spanParameter < knots[0]) {
            from = 0
            to = 1
        } else if (spanParameter > lastCompactKnot) {
            from = knotCount
            to = from + 1
        } else {
            let index = Math.max(0, Math.min(knotCount - 1, BsplineAdaptorBoundary.#hunt(knots, knotCount, spanParameter)))
            while (index + 1 < knotCount && Math.abs(knots[index + 1] - spanParameter) <= tolerance) {
                index++
            }
            from = index + 1
            to = Math.abs(knots[index] - spanParameter) <= tolerance ? from : from + 1
        }
        if (boundaryParameter === bounds[0]) {
            if (from < 1) {
                from = 1
            }
            if (from >= to) {
                to = from + 1
            }
        } else {
            if (to > knotCount) {
                to = knotCount
            }
            if (from >= to) {
                from = to - 1
            }
        }
        // Knot span lookup returns coincident or adjacent compact indices. At an endpoint
        // the trim interval always spans adjacent indices, so clamping leaves exactly one
        // possible index regardless of search order or knot tolerance.
        const index = from - 1
        let flatIndex = index + 1
        for (let i = 1; i < index + 1; i++) {
            flatIndex += multiplicities[i] - 1
        }
        flatIndex += curve.periodic === true ? curve.degree : multiplicities[0] - 1
        return BsplineAdaptorBoundary.#prepareBoundaryState(curve, flatIndex - 1, normalized)
    }

    /**
     * Wraps the parameter before direct or local evaluation of a periodic curve.
     * @param {{ periodic: unknown, degree: unknown, knotVector: unknown }} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number} B-spline curve local parameter.
     */
    static normalizeBsplineCurveLocalParameter(curve, parameter) {
        if (curve.periodic !== true) {
            return parameter
        }
        return BsplineAdaptorBoundary.normalizePeriodicLocalParameter(curve.knotVector, curve.degree, parameter)
    }

    /**
     * Applies the periodic branch of {@link BsplineAdaptorBoundary.normalizeBsplineCurveLocalParameter}
     * from the axis knots alone, so tensor evaluators need no per-axis curve descriptor.
     * @param {number[]} flat Expanded flat knots of the periodic axis.
     * @param {number} degree Axis degree; knots[degree] and knots[length - degree - 1] bound the period.
     * @param {number} parameter Parameter in the axis' parameterization.
     * @returns {number} Parameter inside the closed basis period, or unchanged when already inside.
     */
    static normalizePeriodicLocalParameter(flat, degree, parameter) {
        const first = flat[degree],
            last = flat[flat.length - degree - 1]
        return parameter < first || parameter > last ? BsplineAdaptorBoundary.#inPeriod(parameter, first, last) : parameter
    }

    /**
     * Applies knot interval search with zero-based indexes, including outside-array sentinels.
     * @param {number[]} knots Compact knots; only the first `count` entries are read.
     * @param {number} count Number of compact knots, which may be smaller than the array length for scratch storage.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number} Zero-based index of the knot below `parameter`, -1 before the first knot or `count` past the last.
     */
    static #hunt(knots, count, parameter) {
        if (knots[0] > parameter) {
            return -1
        }
        if (knots[count - 1] < parameter) {
            return count
        }
        let low = 0
        let high = count - 1
        while (high - low > 1) {
            const middle = Math.floor((high + low) / 2)
            if (knots[middle] < parameter) {
                low = middle
            } else {
                high = middle
            }
        }
        return low
    }

    /**
     * Applies periodic parameter wrapping for finite B-spline bounds.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @returns {number} Value.
     */
    static #inPeriod(parameter, first, last) {
        if (Math.abs(parameter) >= 1e100 || Math.abs(first) >= 1e100 || Math.abs(last) >= 1e100) {
            return parameter
        }
        const period = last - first
        if (period < BsplineKnotInsertion.knotComparisonEpsilon(last)) {
            return parameter
        }
        return Math.max(first, parameter + period * Math.ceil((first - parameter) / period))
    }

    /**
     * Selects the principal compact knots and multiplicities, reconstructing them for flat-only descriptors.
     * The reconstruction depends only on the flat knots, degree and periodicity. It runs on every call,
     * because knot arrays may be edited in place between adaptor constructions; only its storage is reused.
     *
     * The selected arrays are published in `#compactKnots` and `#compactMultiplicities`. They are either
     * the descriptor's own arrays or class-owned scratch storage that the next call overwrites, so the
     * caller must finish reading them before another boundary query starts and must not retain them.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `knots`, `multiplicities`, `periodic`.
     * @returns {number} Number of compact knots; scratch entries at and beyond this count are stale.
     */
    static #compactData(curve) {
        if (Array.isArray(curve.knots) && Array.isArray(curve.multiplicities)) {
            BsplineAdaptorBoundary.#compactKnots = curve.knots
            BsplineAdaptorBoundary.#compactMultiplicities = curve.multiplicities
            return curve.knots.length
        }
        const flat = curve.knotVector
        const periodic = Boolean(curve.periodic)
        const knots = BsplineAdaptorBoundary.#scratchKnots
        const multiplicities = BsplineAdaptorBoundary.#scratchMultiplicities
        let count = 0
        const first = periodic ? flat[curve.degree] : flat[0]
        const last = periodic ? flat[flat.length - curve.degree - 1] : flat[flat.length - 1]
        for (let index = 0; index < flat.length; index += 1) {
            const knot = flat[index]
            if (knot < first || knot > last) {
                continue
            }
            // An empty compact list compares its missing last knot as undefined, like at(-1).
            // Both branches yield a boolean, so the last knot never merges with undefined into a boxed value.
            if (count > 0 ? knots[count - 1] === knot : knot === undefined) {
                multiplicities[count - 1]++
            } else {
                knots[count] = knot
                multiplicities[count] = 1
                count += 1
            }
        }
        if (count === 0) {
            // Without any compact knot every index read must stay undefined, not a stale scratch value.
            BsplineAdaptorBoundary.#compactKnots = BsplineAdaptorBoundary.#noValues
            BsplineAdaptorBoundary.#compactMultiplicities = BsplineAdaptorBoundary.#noValues
            return 0
        }
        BsplineAdaptorBoundary.#compactKnots = knots
        BsplineAdaptorBoundary.#compactMultiplicities = multiplicities
        return count
    }

    /**
     * Applies Array.prototype.lastIndexOf's strict-equality search without boxing double elements.
     * @param {number[]} values Flat knot sequence.
     * @param {number} value Knot to find; NaN is never found and signed zeros compare equal.
     * @returns {number} Last matching index, or -1.
     */
    static #lastIndexOf(values, value) {
        for (let index = values.length - 1; index >= 0; index -= 1) {
            if (values[index] === value) {
                return index
            }
        }
        return -1
    }

    /**
     * Applies Array.prototype.indexOf's strict-equality search without boxing double elements.
     * @param {number[]} values Flat knot sequence.
     * @param {number} value Knot to find; NaN is never found and signed zeros compare equal.
     * @returns {number} First matching index, or -1.
     */
    static #indexOf(values, value) {
        for (let index = 0; index < values.length; index += 1) {
            if (values[index] === value) {
                return index
            }
        }
        return -1
    }

    /**
     * Applies spline evaluation setup's supplied-index validity gate before any local pole evaluation.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `degree`, `knotVector`.
     * @param {number} span Span used by the operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {{ span: unknown, parameter: unknown }} Boundary state.
     */
    static #prepareBoundaryState(curve, span, parameter) {
        if (span < curve.degree || span >= curve.knotVector.length - curve.degree) {
            span = BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, curve.degree, parameter)
        }
        return { span, parameter }
    }
}
