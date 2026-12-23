import { BsplineKnotInsertion } from '../../../curves/bspline-knots.mjs'
import { applyCoordinateBohm3, applyCoordinateBohm4 } from './basis-evaluation.mjs'

/** Builds and evaluates local B-spline surface polynomials. */
export class BsplineSurfacePolynomial {
    // This is a proposed index for the next Hunt, never ownership of a curve or
    // its knots. Every call checks the current vector and both interval endpoints.
    static #lastLocatedCacheSpan = 0
    // Parameter and epsilon parameter of the next #locateStagedCacheSpan call. The search is too
    // large to inline; a computed double passed to it as an argument would be boxed at every call
    // site, so the small public entry stores both here and the search reads them on entry.
    static #locateParameters = new Float64Array(2)

    /**
     * Locates the non-degenerate flat-knot span used by the B-spline cache.
     *
     * The epsilon parameter is consumed only through `Math.abs`, which applies ToNumber exactly as the
     * Float64Array store below does; every primitive, including undefined and null, therefore stages the
     * same value. The parameter itself is staged only after it passed the finite-number check.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} degree B-spline degree.
     * @param {number} parameter Surface parameter.
     * @param {number} [epsilonParameter=parameter] Original parameter retained by knot span lookup for epsilon.
     * @returns {number|null} Span index in the expanded knot vector.
     * @internal
     */
    static locateCacheSpan(knotVector, degree, parameter, epsilonParameter = parameter) {
        if (!Array.isArray(knotVector) || knotVector.length < 2 * degree + 2 || !Number.isFinite(parameter)) {
            return null
        }
        const staged = BsplineSurfacePolynomial.#locateParameters
        staged[0] = parameter
        staged[1] = epsilonParameter
        return BsplineSurfacePolynomial.#locateStagedCacheSpan(knotVector, degree)
    }

    /**
     * Runs {@link BsplineSurfacePolynomial.locateCacheSpan} for a parameter read from packed storage, with
     * the parameter itself as the epsilon parameter. Span misses reach this search on low-frequency paths
     * that the compiler leaves uninlined; reading the double here keeps it from being boxed at the call.
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} degree B-spline degree.
     * @param {Float64Array} parameters Storage holding the parameter.
     * @param {number} index Index of the parameter inside `parameters`.
     * @returns {number|null} Span index in the expanded knot vector.
     * @internal
     */
    static locateCacheSpanAt(knotVector, degree, parameters, index) {
        const parameter = parameters[index]
        if (!Array.isArray(knotVector) || knotVector.length < 2 * degree + 2 || !Number.isFinite(parameter)) {
            return null
        }
        const staged = BsplineSurfacePolynomial.#locateParameters
        staged[0] = parameter
        staged[1] = parameter
        return BsplineSurfacePolynomial.#locateStagedCacheSpan(knotVector, degree)
    }

    /**
     * Runs knot span lookup's cache-span search for the staged parameters of
     * {@link BsplineSurfacePolynomial.locateCacheSpan}, which already validated the knot vector and parameter.
     * @param {number[]} knotVector Expanded knot vector with at least `2 * degree + 2` knots.
     * @param {number} degree B-spline degree.
     * @returns {number|null} Span index in the expanded knot vector.
     */
    static #locateStagedCacheSpan(knotVector, degree) {
        const parameter = BsplineSurfacePolynomial.#locateParameters[0]
        const epsilonParameter = BsplineSurfacePolynomial.#locateParameters[1]
        // Proves that a point inside a bracket is clear of knot span lookup's knot-coincidence tests
        // when its upper gap exceeds this bound. The binary64 spacing at normal magnitude x is at most
        // |x| * 2^-52. Rounding that bound cannot take it below the representable spacing. Subnormals
        // require a floor of Number.MIN_VALUE. Limit the magnitude further by the last knot. Inside
        // a bracket its entire width is at least the upper gap. A smaller gap goes through the exact
        // epsilon and repeated-knot walk. The bound is a pure function of the staged epsilon
        // parameter, so it is formed once; each test is a plain comparison and no computed gap is
        // passed boxed to a helper call that the low-frequency branches would leave uninlined.
        const knotSpacing = Math.max(Number.MIN_VALUE, Math.abs(epsilonParameter) * Number.EPSILON)
        const first = degree
        const last = knotVector.length - degree - 1
        const lastSpan = last - 1
        // With one span there is no alternative interval to select, including
        // extrapolation. The cache validity check also returns directly
        // for its final span without computing knot-coincidence epsilon.
        if (first === lastSpan) {
            return first
        }
        const hint = BsplineSurfacePolynomial.#lastLocatedCacheSpan
        // A strict bracket in the current vector proves Hunt's index. Sequential
        // adaptor samples often move by one span. Keep the exact coincidence
        // walk for any upper gap that could be within the knot epsilon.
        if (hint >= first && hint <= lastSpan) {
            const lower = knotVector[hint]
            const upper = knotVector[hint + 1]
            if (parameter > lower && parameter < upper) {
                if (hint === lastSpan || upper - parameter > knotSpacing) {
                    return hint
                }
            } else if (parameter > upper && hint < lastSpan) {
                const nextUpper = knotVector[hint + 2]
                if (parameter < nextUpper &&
                    (hint + 1 === lastSpan || nextUpper - parameter > knotSpacing)) {
                    BsplineSurfacePolynomial.#lastLocatedCacheSpan = hint + 1
                    return hint + 1
                }
            } else if (
                parameter < lower && hint > first && parameter > knotVector[hint - 1] &&
                lower - parameter > knotSpacing
            ) {
                BsplineSurfacePolynomial.#lastLocatedCacheSpan = hint - 1
                return hint - 1
            }
        }
        let span = first
        if (parameter > knotVector[first]) {
            if (parameter >= knotVector[last]) {
                return lastSpan
            }
            let high = last
            while (high - span > 1) {
                // Hunt bisects integer knot indices. The distance fits an unsigned array index.
                const middle = span + ((high - span) >>> 1)
                if (parameter < knotVector[middle]) {
                    high = middle
                } else {
                    span = middle
                }
            }
            BsplineSurfacePolynomial.#lastLocatedCacheSpan = span
            if (span === lastSpan || knotVector[span + 1] - parameter > knotSpacing) {
                return span
            }
        }

        // Knot span lookup uses the adjacent representable spacing. Its clamp
        // makes the final interval independent of any subsequent coincidence test.
        const epsilon = BsplineKnotInsertion.knotComparisonEpsilon(Math.min(Math.abs(knotVector[knotVector.length - 1]), Math.abs(epsilonParameter)))
        let upper = knotVector[span + 1]
        if (Math.abs(parameter - upper) <= epsilon) {
            span += 1
            if (span === lastSpan) {
                return span
            }
            upper = knotVector[span + 1]
        }
        let lower = knotVector[span]
        while (Math.abs(upper - lower) <= epsilon) {
            span += 1
            if (span >= knotVector.length - 1) {
                break
            }
            lower = upper
            upper = knotVector[span + 1]
        }
        return span <= lastSpan ? span : null
    }

    /**
     * Builds the local flat-knot window used by the cache conversion.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Located span index.
     * @param {number} degree B-spline degree.
     * @returns {number[]} Local knot window.
     * @internal
     */
    static buildCacheKnots(knotVector, span, degree) {
        const start = span - degree + 1
        return knotVector.slice(start, start + 2 * degree)
    }

    /**
     * Copies the local flat-knot window of {@link BsplineSurfacePolynomial.buildCacheKnots} into caller-owned storage.
     * The copied values are the same doubles; only windows that slice would shorten or wrap keep a fresh slice.
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Located span index.
     * @param {number} degree B-spline degree.
     * @param {number[]} out Synchronous scratch storage, overwritten from index zero.
     * @returns {number[]} `out` when the complete window exists, otherwise the equivalent fresh slice.
     * @internal
     */
    static copyCacheKnots(knotVector, span, degree, out) {
        const start = span - degree + 1
        const count = 2 * degree
        if (!(start >= 0 && start + count <= knotVector.length)) {
            return knotVector.slice(start, start + count)
        }
        for (let index = 0; index < count; index += 1) {
            out[index] = knotVector[start + index]
        }
        return out
    }

    /**
     * Ensures that ordinary double scratch storage holds at least `length` slots.
     * Growth appends doubles, so the array keeps packed double elements like the pole arrays it replaces.
     * @param {number[]} storage Module-owned scratch array.
     * @param {number} length Required slot count.
     * @returns {number[]} The same array, grown when necessary.
     * @internal
     */
    static ensureScratch(storage, length) {
        while (storage.length < length) {
            storage.push(0.5)
        }
        return storage
    }

    /**
     * Converts a span builder's private double-precision pole array, retaining all derivative orders.
     * The ordinary in-place entry points preserve intermediate stores to foreign or overlapping buffers.
     * @param {number} parameter Expansion parameter for the selected interval.
     * @param {number} degree Degree of the active span.
     * @param {number[]} knots Flat knots of this interval, separate from the private pole storage.
     * @param {number} dimension Number of Cartesian or homogeneous components in each pole.
     * @param {number[]} poles Freshly constructed ordinary array owned by the span builder.
     * @param {number} [offset=0] First coordinate of the active pole block.
     * @returns {void}
     */
    static convertOwnedSpan(parameter, degree, knots, dimension, poles, offset = 0) {
        if (degree !== 3 || (dimension !== 3 && dimension !== 4)) {
            BsplineSurfacePolynomial.applyCacheBohm(parameter, degree, degree, knots, dimension, poles, offset)
            return
        }
        // Boehm knot-span reduction takes three divided differences, translates the Taylor coefficients,
        // and applies the falling factorial to each derivative. Keep each Cartesian or homogeneous axis in registers.
        // Keep B-spline curve evaluation's descending divided-difference knot reads, including the second read of unequal knots.
        const cd = knots[5] === knots[2] ? 0 : 1 / (knots[5] - knots[2])
        const bc = knots[4] === knots[1] ? 0 : 1 / (knots[4] - knots[1])
        const ab = knots[3] === knots[0] ? 0 : 1 / (knots[3] - knots[0])
        const bcd = knots[4] === knots[2] ? 0 : 1 / (knots[4] - knots[2])
        const abc = knots[3] === knots[1] ? 0 : 1 / (knots[3] - knots[1])
        const abcd = knots[3] === knots[2] ? 0 : 1 / (knots[3] - knots[2])
        const t0 = parameter - knots[0]
        const t1 = parameter - knots[1]
        const t2 = parameter - knots[2]
        for (let axis = 0; axis < dimension; axis++) {
            const first = offset + axis
            const second = first + dimension
            const third = second + dimension
            const fourth = third + dimension
            let a = poles[first]
            let b = (poles[second] - a) * ab
            const deltaBC = (poles[third] - poles[second]) * bc
            const deltaCD = (poles[fourth] - poles[third]) * cd
            let c = (deltaBC - b) * abc
            const d = ((deltaCD - deltaBC) * bcd - c) * abcd
            a += t0 * b
            b += t1 * c
            a += t1 * b
            c += t2 * d
            b += t2 * c
            a += t2 * b
            poles[first] = a
            poles[second] = b * 3
            poles[third] = c * 6
            poles[fourth] = d * 6
        }
    }

    /**
     * Applies the Boehm knot-span reduction conversion in place.
     *
     * @param {number} parameter Span-center parameter.
     * @param {number} degree B-spline degree.
     * @param {number} derivativeOrder Requested conversion order.
     * @param {ArrayLike<number>} knots Local flat-knot window, which may share storage with the poles.
     * @param {number} dimension Pole block dimension.
     * @param {{[index: number]: number}} poles Mutable coordinates preserving all intermediate writes at the storage precision.
     * @param {number} [offset=0] First scalar of the active pole block.
     * @internal
     * @returns {void}
     */
    static applyCacheBohm(parameter, degree, derivativeOrder, knots, dimension, poles, offset = 0) {
        if (dimension === 3) {
            return applyCoordinateBohm3(parameter, degree, derivativeOrder, knots, poles, offset)
        }
        if (dimension === 4) {
            return applyCoordinateBohm4(parameter, degree, derivativeOrder, knots, poles, offset)
        }
        const maxOrder = Math.min(derivativeOrder, degree)
        const degreeMinusOne = degree - 1
        let doubledDegreeOffset = (degree << 1) + 1

        for (let level = 0; level < degree; level += 1) {
            doubledDegreeOffset -= 1
            let poleOffset = offset + degree * dimension
            let previousPoleOffset = poleOffset - dimension
            let knotOffset = doubledDegreeOffset
            for (let index = degreeMinusOne; index >= level; index -= 1) {
                knotOffset -= 1
                const coefficient = knots[knotOffset] === knots[index] ? 0 : 1 / (knots[knotOffset] - knots[index])
                for (let axis = 0; axis < dimension; axis += 1) {
                    poles[poleOffset] -= poles[previousPoleOffset]
                    poles[poleOffset] *= coefficient
                    poleOffset += 1
                    previousPoleOffset += 1
                }
                poleOffset -= dimension * 2
                previousPoleOffset -= dimension * 2
            }
        }

        let baseOffset = offset - dimension
        for (let level = 0; level < degree; level += 1) {
            baseOffset += dimension
            let poleOffset = baseOffset
            let nextPoleOffset = poleOffset + dimension
            const coefficient = parameter - knots[level]
            for (let index = level; index >= 0; index -= 1) {
                for (let axis = 0; axis < dimension; axis += 1) {
                    poles[poleOffset] += coefficient * poles[nextPoleOffset]
                    poleOffset += 1
                    nextPoleOffset += 1
                }
                poleOffset -= dimension * 2
                nextPoleOffset -= dimension * 2
            }
        }

        let factor = degree
        let remainingDegree = degree
        let poleOffset = offset + dimension
        for (let order = 1; order <= maxOrder; order += 1) {
            for (let axis = 0; axis < dimension; axis += 1) {
                poles[poleOffset] *= factor
                poleOffset += 1
            }
            remainingDegree -= 1
            factor *= remainingDegree
        }
    }

    /**
     * Applies the Bohm conversion to an offset pole block.
     *
     * @param {number} parameter Evaluation parameter.
     * @param {number} degree B-spline degree.
     * @param {number} derivativeOrder Requested derivative order.
     * @param {ArrayLike<number>} knots Local flat-knot window, which may share storage with the poles.
     * @param {number} dimension Pole block dimension.
     * @param {{[index: number]: number}} poles Mutable coordinates preserving all intermediate writes at the storage precision.
     * @param {number} offset First scalar of the target pole block.
     * @returns {void}
     * @internal
     */
    static applyCacheBohmAtOffset(parameter, degree, derivativeOrder, knots, dimension, poles, offset) {
        // Update only the active block, leaving adjacent poles in place.
        BsplineSurfacePolynomial.applyCacheBohm(parameter, degree, derivativeOrder, knots, dimension, poles, offset)
    }

    /**
     * Applies the in-place B-spline evaluation reduction to one offset pole block.
     *
     * @param {number} parameter Evaluation parameter.
     * @param {number} degree B-spline degree.
     * @param {number[]} knots Local flat-knot window.
     * @param {number} dimension Pole dimension.
     * @param {number[]} poles Mutable complete pole array.
     * @param {number} offset First scalar of the target pole block.
     * @returns {void}
     * @internal
     */
    static applyEvaluationAtOffset(parameter, degree, knots, dimension, poles, offset) {
        const degreeMinusOne = degree - 1
        let remaining = degree + 1
        for (let step = -1; step < degreeMinusOne; step += 1) {
            remaining -= 1
            let poleOffset = offset
            let upperKnotIndex = degreeMinusOne
            let lowerKnotIndex = step
            for (let index = 0; index < remaining; index += 1) {
                upperKnotIndex += 1
                lowerKnotIndex += 1
                const firstScale = (knots[upperKnotIndex] - parameter) / (knots[upperKnotIndex] - knots[lowerKnotIndex])
                const secondScale = 1 - firstScale
                // Specialize the reductions for three and four coordinates before the general case.
                if (dimension === 3 || dimension === 4) {
                    const nextPoleOffset = poleOffset + dimension
                    poles[poleOffset] *= firstScale
                    poles[poleOffset] += secondScale * poles[nextPoleOffset]
                    poles[poleOffset + 1] *= firstScale
                    poles[poleOffset + 1] += secondScale * poles[nextPoleOffset + 1]
                    poles[poleOffset + 2] *= firstScale
                    poles[poleOffset + 2] += secondScale * poles[nextPoleOffset + 2]
                    if (dimension === 4) {
                        poles[poleOffset + 3] *= firstScale
                        poles[poleOffset + 3] += secondScale * poles[nextPoleOffset + 3]
                    }
                } else {
                    for (let axis = 0; axis < dimension; axis += 1) {
                        poles[poleOffset + axis] *= firstScale
                        poles[poleOffset + axis] += secondScale * poles[poleOffset + dimension + axis]
                    }
                }
                poleOffset += dimension
            }
        }
    }

    /**
     * Evaluates one component vector using the descending Horner order of polynomial value evaluation.
     *
     * @param {number} parameter Evaluation parameter in the normalized knot span.
     * @param {number} degree Highest power in the coefficient table.
     * @param {number} dimension Number of components per coefficient row.
     * @param {number[]} coefficients Consecutive component vectors, from the constant term to the leading power.
     * @returns {number[]} Independently owned vector of evaluated components.
     * @internal
     */
    static evaluateCachePolynomial(parameter, degree, dimension, coefficients) {
        // The fixed three-dimensional polynomial evaluator stores
        // XYZ in local scalars. Each component
        // follows the same ordered Horner multiply and add.
        if (dimension === 3) {
            let offset = degree * 3
            let x = coefficients[offset]
            let y = coefficients[offset + 1]
            let z = coefficients[offset + 2]
            for (let index = 0; index < degree; index += 1) {
                offset -= 3
                x = x * parameter + coefficients[offset]
                y = y * parameter + coefficients[offset + 1]
                z = z * parameter + coefficients[offset + 2]
            }
            return [x, y, z]
        }
        if (degree === 3 && Array.isArray(coefficients)) {
            // Polynomial value evaluation reduces the cubic, quadratic, linear and constant rows
            // in this order. Keep each component in a scalar through all three stages.
            const result = new Array(dimension)
            const quadratic = dimension * 2
            const cubic = dimension * 3
            for (let axis = 0; axis < dimension; axis++) {
                let value = coefficients[cubic + axis] * parameter + coefficients[quadratic + axis]
                value = value * parameter + coefficients[dimension + axis]
                result[axis] = value * parameter + coefficients[axis]
            }
            return result
        }
        const result = coefficients.slice(degree * dimension, (degree + 1) * dimension)
        for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
            const coefficientOffset = (degree - 1 - degreeIndex) * dimension
            for (let axis = 0; axis < dimension; axis += 1) {
                result[axis] = result[axis] * parameter + coefficients[coefficientOffset + axis]
            }
        }

        return result
    }

    /**
     * Writes {@link BsplineSurfacePolynomial.evaluateCachePolynomial} into caller-owned storage.
     * Every component follows the same descending Horner multiply and add; the generic,
     * cubic and XYZ specializations of the fresh-array method are the same recurrence.
     * @param {number} parameter Evaluation parameter in the normalized knot span.
     * @param {number} degree Highest power in the coefficient table.
     * @param {number} dimension Number of components per coefficient row.
     * @param {ArrayLike<number>} coefficients Consecutive component vectors, from the constant term to the leading power.
     * @param {number[]} out Storage for `dimension` components; it must not alias `coefficients`.
     * @returns {number[]} `out`, overwritten from index zero.
     * @internal
     */
    static evaluateCachePolynomialInto(parameter, degree, dimension, coefficients, out) {
        if (dimension === 3) {
            let offset = degree * 3
            let x = coefficients[offset]
            let y = coefficients[offset + 1]
            let z = coefficients[offset + 2]
            for (let index = 0; index < degree; index += 1) {
                offset -= 3
                x = x * parameter + coefficients[offset]
                y = y * parameter + coefficients[offset + 1]
                z = z * parameter + coefficients[offset + 2]
            }
            out[0] = x
            out[1] = y
            out[2] = z
            return out
        }
        // Polynomial value evaluation reduces each coordinate independently. Evaluate four
        // components together when the row divides evenly, as all XYZW rows do.
        if (dimension % 4 === 0) {
            for (let axis = 0; axis < dimension; axis += 4) {
                let offset = degree * dimension + axis
                let x = coefficients[offset]
                let y = coefficients[offset + 1]
                let z = coefficients[offset + 2]
                let w = coefficients[offset + 3]
                for (let power = degree; power > 0; power -= 1) {
                    offset -= dimension
                    x = x * parameter + coefficients[offset]
                    y = y * parameter + coefficients[offset + 1]
                    z = z * parameter + coefficients[offset + 2]
                    w = w * parameter + coefficients[offset + 3]
                }
                out[axis] = x
                out[axis + 1] = y
                out[axis + 2] = z
                out[axis + 3] = w
            }
            return out
        }
        const leading = degree * dimension
        for (let axis = 0; axis < dimension; axis += 1) {
            let value = coefficients[leading + axis]
            for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
                value = value * parameter + coefficients[(degree - 1 - degreeIndex) * dimension + axis]
            }
            out[axis] = value
        }
        return out
    }

    /**
     * Writes {@link BsplineSurfacePolynomial.evaluateCachePolynomialDerivatives} rows into caller-owned storage.
     * Row `order` occupies `out[outOffset + order * dimension...]`. Unrequested or vanishing orders up to
     * `derivativeOrder` are positive zero rows, exactly like the fresh method's padding. Each component keeps
     * the same second/first/value Horner statement order. The local parameter is read from packed storage:
     * this evaluator is called without inlining, and a computed double argument would be boxed per call.
     * @param {Float64Array} parameters Storage holding the local span parameter.
     * @param {number} parameterIndex Index of the local span parameter inside `parameters`.
     * @param {number} degree Polynomial degree.
     * @param {number} dimension Coefficient dimension.
     * @param {ArrayLike<number>} coefficients Low-to-high polynomial coefficients.
     * @param {number} coefficientOffset First scalar of the coefficient table inside `coefficients`.
     * @param {number} derivativeOrder Highest derivative order, from zero through two.
     * @param {number[]} out Scratch storage; must not overlap the coefficient table.
     * @param {number} outOffset First scalar written in `out`.
     * @returns {void}
     * @internal
     */
    static evaluateCachePolynomialDerivativesInto(
        parameters, parameterIndex, degree, dimension, coefficients, coefficientOffset, derivativeOrder, out, outOffset
    ) {
        const parameter = parameters[parameterIndex]
        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 2, degree))
        const valueOffset = outOffset
        const firstOffset = outOffset + dimension
        const secondOffset = firstOffset + dimension
        const leading = coefficientOffset + degree * dimension
        for (let axis = 0; axis < dimension; axis += 1) {
            out[valueOffset + axis] = coefficients[leading + axis]
            if (maxDerivativeOrder >= 1) {
                out[firstOffset + axis] = 0
            }
            if (maxDerivativeOrder >= 2) {
                out[secondOffset + axis] = 0
            }
        }
        for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
            const rowOffset = coefficientOffset + (degree - 1 - degreeIndex) * dimension
            for (let axis = 0; axis < dimension; axis += 1) {
                const currentValue = out[valueOffset + axis]
                if (maxDerivativeOrder >= 2) {
                    const currentFirstDerivative = out[firstOffset + axis]
                    out[secondOffset + axis] = out[secondOffset + axis] * parameter + currentFirstDerivative * 2
                    out[firstOffset + axis] = currentFirstDerivative * parameter + currentValue
                } else if (maxDerivativeOrder >= 1) {
                    out[firstOffset + axis] = out[firstOffset + axis] * parameter + currentValue
                }
                out[valueOffset + axis] = currentValue * parameter + coefficients[rowOffset + axis]
            }
        }
        for (let order = maxDerivativeOrder + 1; order <= derivativeOrder; order += 1) {
            const rowOffset = outOffset + order * dimension
            for (let axis = 0; axis < dimension; axis += 1) {
                out[rowOffset + axis] = 0
            }
        }
    }

    /**
     * Writes {@link BsplineSurfacePolynomial.evaluateThreeComponentCachePolynomialDerivatives} rows into caller-owned storage.
     * Row `order` occupies three scalars at `out[outOffset + order * 3]`; padding rows are positive zeros.
     * As in {@link BsplineSurfacePolynomial.evaluateCachePolynomialDerivativesInto}, the local parameter
     * is read from packed storage so it does not cross the call boxed.
     * @param {Float64Array} parameters Storage holding the local span parameter.
     * @param {number} parameterIndex Index of the local span parameter inside `parameters`.
     * @param {number} degree Polynomial degree.
     * @param {ArrayLike<number>} coefficients Storage holding low-to-high three-component coefficients.
     * @param {number} coefficientOffset First scalar of the coefficient table inside `coefficients`.
     * @param {number} derivativeOrder Highest derivative order, from zero through two.
     * @param {number[]} out Scratch storage; must not overlap the coefficient table.
     * @param {number} outOffset First scalar written in `out`.
     * @returns {void}
     * @internal
     */
    static evaluateThreeComponentCachePolynomialDerivativesInto(
        parameters, parameterIndex, degree, coefficients, coefficientOffset, derivativeOrder, out, outOffset
    ) {
        const parameter = parameters[parameterIndex]
        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 2, degree))
        const valueOffset = coefficientOffset + degree * 3
        let valueX = coefficients[valueOffset]
        let valueY = coefficients[valueOffset + 1]
        let valueZ = coefficients[valueOffset + 2]
        let firstDerivativeX = 0
        let firstDerivativeY = 0
        let firstDerivativeZ = 0
        let secondDerivativeX = 0
        let secondDerivativeY = 0
        let secondDerivativeZ = 0

        for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
            const rowOffset = coefficientOffset + (degree - 1 - degreeIndex) * 3
            const currentValueX = valueX
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivativeX = firstDerivativeX
                secondDerivativeX = secondDerivativeX * parameter + currentFirstDerivativeX * 2
                firstDerivativeX = currentFirstDerivativeX * parameter + currentValueX
            } else if (maxDerivativeOrder >= 1) {
                firstDerivativeX = firstDerivativeX * parameter + currentValueX
            }
            valueX = currentValueX * parameter + coefficients[rowOffset]

            const currentValueY = valueY
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivativeY = firstDerivativeY
                secondDerivativeY = secondDerivativeY * parameter + currentFirstDerivativeY * 2
                firstDerivativeY = currentFirstDerivativeY * parameter + currentValueY
            } else if (maxDerivativeOrder >= 1) {
                firstDerivativeY = firstDerivativeY * parameter + currentValueY
            }
            valueY = currentValueY * parameter + coefficients[rowOffset + 1]

            const currentValueZ = valueZ
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivativeZ = firstDerivativeZ
                secondDerivativeZ = secondDerivativeZ * parameter + currentFirstDerivativeZ * 2
                firstDerivativeZ = currentFirstDerivativeZ * parameter + currentValueZ
            } else if (maxDerivativeOrder >= 1) {
                firstDerivativeZ = firstDerivativeZ * parameter + currentValueZ
            }
            valueZ = currentValueZ * parameter + coefficients[rowOffset + 2]
        }

        out[outOffset] = valueX
        out[outOffset + 1] = valueY
        out[outOffset + 2] = valueZ
        if (derivativeOrder >= 1) {
            // Orders above the polynomial degree retain the fresh method's positive zero padding.
            out[outOffset + 3] = maxDerivativeOrder >= 1 ? firstDerivativeX : 0
            out[outOffset + 4] = maxDerivativeOrder >= 1 ? firstDerivativeY : 0
            out[outOffset + 5] = maxDerivativeOrder >= 1 ? firstDerivativeZ : 0
        }
        if (derivativeOrder >= 2) {
            out[outOffset + 6] = maxDerivativeOrder >= 2 ? secondDerivativeX : 0
            out[outOffset + 7] = maxDerivativeOrder >= 2 ? secondDerivativeY : 0
            out[outOffset + 8] = maxDerivativeOrder >= 2 ? secondDerivativeZ : 0
        }
    }

    /**
     * Evaluates one cache polynomial and its local-parameter derivatives.
     *
     * @param {number} parameter Local span parameter.
     * @param {number} degree Polynomial degree.
     * @param {number} dimension Coefficient dimension.
     * @param {number[]} coefficients Low-to-high polynomial coefficients.
     * @param {number} derivativeOrder Highest derivative order.
     * @returns {number[][]} Derivative values from order 0 upward.
     * @internal
     */
    static evaluateCachePolynomialDerivatives(parameter, degree, dimension, coefficients, derivativeOrder) {
        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 2, degree))

        const value = coefficients.slice(degree * dimension, (degree + 1) * dimension)
        const firstDerivative = maxDerivativeOrder >= 1 ? new Array(dimension).fill(0) : null
        const secondDerivative = maxDerivativeOrder >= 2 ? new Array(dimension).fill(0) : null

        for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
            const coefficientOffset = (degree - 1 - degreeIndex) * dimension
            for (let axis = 0; axis < dimension; axis += 1) {
                const currentValue = value[axis]
                if (maxDerivativeOrder >= 2) {
                    const currentFirstDerivative = firstDerivative[axis]
                    secondDerivative[axis] = secondDerivative[axis] * parameter + currentFirstDerivative * 2
                    firstDerivative[axis] = currentFirstDerivative * parameter + currentValue
                } else if (maxDerivativeOrder >= 1) {
                    firstDerivative[axis] = firstDerivative[axis] * parameter + currentValue
                }
                value[axis] = currentValue * parameter + coefficients[coefficientOffset + axis]
            }
        }

        const results = [value]
        if (maxDerivativeOrder >= 1) {
            results.push(firstDerivative)
        }
        if (maxDerivativeOrder >= 2) {
            results.push(secondDerivative)
        }
        while (results.length <= derivativeOrder) {
            results.push(new Array(dimension).fill(0))
        }
        return results
    }

    /**
     * Evaluates one three-component cache polynomial and only its requested derivatives.
     *
     * This preserves the generic Horner statement and axis order while avoiding the generic dimension loop
     * and derivative rows that a triangular tensor-product derivative state cannot consume.
     *
     * @param {number} parameter Local span parameter.
     * @param {number} degree Polynomial degree.
     * @param {number[]} coefficients Low-to-high three-component polynomial coefficients.
     * @param {number} derivativeOrder Highest derivative order.
     * @returns {number[][]} Three-component derivative values from order zero upward.
     * @internal
     */
    static evaluateThreeComponentCachePolynomialDerivatives(parameter, degree, coefficients, derivativeOrder) {
        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 2, degree))
        const valueOffset = degree * 3
        let valueX = coefficients[valueOffset]
        let valueY = coefficients[valueOffset + 1]
        let valueZ = coefficients[valueOffset + 2]
        let firstDerivativeX = 0
        let firstDerivativeY = 0
        let firstDerivativeZ = 0
        let secondDerivativeX = 0
        let secondDerivativeY = 0
        let secondDerivativeZ = 0

        for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
            const coefficientOffset = (degree - 1 - degreeIndex) * 3
            const currentValueX = valueX
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivativeX = firstDerivativeX
                secondDerivativeX = secondDerivativeX * parameter + currentFirstDerivativeX * 2
                firstDerivativeX = currentFirstDerivativeX * parameter + currentValueX
            } else if (maxDerivativeOrder >= 1) {
                firstDerivativeX = firstDerivativeX * parameter + currentValueX
            }
            valueX = currentValueX * parameter + coefficients[coefficientOffset]

            const currentValueY = valueY
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivativeY = firstDerivativeY
                secondDerivativeY = secondDerivativeY * parameter + currentFirstDerivativeY * 2
                firstDerivativeY = currentFirstDerivativeY * parameter + currentValueY
            } else if (maxDerivativeOrder >= 1) {
                firstDerivativeY = firstDerivativeY * parameter + currentValueY
            }
            valueY = currentValueY * parameter + coefficients[coefficientOffset + 1]

            const currentValueZ = valueZ
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivativeZ = firstDerivativeZ
                secondDerivativeZ = secondDerivativeZ * parameter + currentFirstDerivativeZ * 2
                firstDerivativeZ = currentFirstDerivativeZ * parameter + currentValueZ
            } else if (maxDerivativeOrder >= 1) {
                firstDerivativeZ = firstDerivativeZ * parameter + currentValueZ
            }
            valueZ = currentValueZ * parameter + coefficients[coefficientOffset + 2]
        }

        const results = [[valueX, valueY, valueZ]]
        if (maxDerivativeOrder >= 1) {
            results.push([firstDerivativeX, firstDerivativeY, firstDerivativeZ])
        }
        if (maxDerivativeOrder >= 2) {
            results.push([secondDerivativeX, secondDerivativeY, secondDerivativeZ])
        }
        while (results.length <= derivativeOrder) {
            results.push([0, 0, 0])
        }
        return results
    }
}

/** Scopes B-spline evaluation flags and curve-cache diagnostics. */
export class BsplineEvaluationTrace {
    static #activeFlags = null
    // Whether an operation scope is active and neither curve cache diagnostic is enabled.
    static #quiet = false

    /**
     * Captures evaluator diagnostics once for a synchronous meshing operation.
     * Trace sessions likewise establish their settings before entering the numerical loops.
     * Standalone evaluator calls continue to observe the current environment on each call.
     * @template T
     * @param {function(): T} operation Synchronous import preparation or mesh job.
     * @returns {T} Operation result.
     */
    static withTraceContext(operation) {
        if (BsplineEvaluationTrace.#activeFlags) {
            return operation()
        }
        const flags = BsplineEvaluationTrace.#readEvaluationTraceFlags()
        BsplineEvaluationTrace.#activeFlags = flags
        BsplineEvaluationTrace.#quiet = !flags.curveCache && !flags.isoCache
        try {
            return operation()
        } finally {
            BsplineEvaluationTrace.#activeFlags = null
            BsplineEvaluationTrace.#quiet = false
        }
    }

    /**
     * Reports whether curve cache evaluations need no diagnostics for the rest of the active operation.
     * Outside an operation scope the switches may change before every call, so the answer is false there.
     * @returns {boolean} Whether an operation scope is active without curve or iso cache tracing.
     */
    static get isQuiet() {
        return BsplineEvaluationTrace.#quiet
    }

    /**
     * Reports whether this operation can skip materializing tracing intermediates for surface cache evaluations.
     * @returns {boolean} True only inside an active trace scope without surface cache diagnostics.
     */
    static get isSurfaceQuiet() {
        return BsplineEvaluationTrace.#activeFlags !== null && !BsplineEvaluationTrace.#activeFlags.bsplineCache
    }

    /**
     * Returns active diagnostics, or current settings outside an operation scope.
     * @returns {unknown} Value produced by the current evaluation trace flags.
     */
    static resolveTraceFlags() {
        return BsplineEvaluationTrace.#activeFlags ?? BsplineEvaluationTrace.#readEvaluationTraceFlags()
    }

    /**
     * Evaluates one B-spline curve cache point while curve-cache or iso-cache tracing is active,
     * emitting the raw point before rational conversion and, for iso tracing, both representations.
     * @param {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry.
     * @param {number} localParameter Normalized parameter inside the span.
     * @param {number} traceParameter Curve or grid parameter reported by the diagnostic.
     * @param {number} span Located flat-knot span.
     * @param {{curveCache?: boolean, isoCache?: boolean}} traceFlags Active trace flags.
     * @returns {number[]} Newly owned Cartesian point.
     */
    static evaluateTracedCurveCachePoint(entry, localParameter, traceParameter, span, traceFlags) {
        const point = BsplineSurfacePolynomial.evaluateCachePolynomial(localParameter, entry.degree, entry.dimension, entry.coefficients)
        if (traceFlags.curveCache) {
            BsplineEvaluationTrace.traceCurveCachePoint(traceParameter, span, entry, localParameter, point)
        }
        if (entry.dimension === 4) {
            const homogeneous = traceFlags.isoCache ? point.slice() : null
            const weight = point[3]
            point[0] /= weight
            point[1] /= weight
            point[2] /= weight
            point.length = 3
            if (traceFlags.isoCache) {
                console.log(
                    'ISO_CACHE',
                    JSON.stringify({
                        localParameter,
                        spanLength: entry.spanLength,
                        coefficients: entry.coefficients,
                        homogeneous: [homogeneous],
                        cartesian: [point]
                    })
                )
            }
        }
        return point
    }

    /**
     * Emits the existing raw cache-point diagnostic before rational conversion.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} span Span used by the operation.
     * @param {{ spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[] }} entry Entry selected from the current index or cache.
     * @param {number} localParameter Local parameter used by the operation.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {void}
     */
    static traceCurveCachePoint(parameter, span, entry, localParameter, point) {
        console.log(
            'CURVE_CACHE',
            JSON.stringify({
                parameter,
                span,
                spanStart: entry.spanStart,
                spanLength: entry.spanLength,
                localParameter,
                degree: entry.degree,
                dimension: entry.dimension,
                coefficients: entry.coefficients,
                point
            })
        )
    }

    /**
     * Reads diagnostic switches without accessing absent coordinate filters in ordinary imports.
     * @returns {{ bsplineCache: boolean, bsplineCacheU: number, bsplineCacheV: number, curveCache: boolean, isoCache: boolean, replayPoint: unknown }} Evaluation trace flags.
     */
    static #readEvaluationTraceFlags() {
        const environment = typeof process === 'undefined' ? null : process.env
        const bsplineCache = environment?.DEBUG_BSPLINE_CACHE === '1'
        return {
            bsplineCache,
            bsplineCacheU: bsplineCache ? Number(environment.DEBUG_BSPLINE_CACHE_U) : NaN,
            bsplineCacheV: bsplineCache ? Number(environment.DEBUG_BSPLINE_CACHE_V) : NaN,
            curveCache: environment?.DEBUG_CURVE_CACHE_COEFFICIENTS === '1',
            isoCache: environment?.DEBUG_ISO_CACHE === '1',
            replayPoint: environment?.DEBUG_REPLAY_POINT ?? ''
        }
    }
}
