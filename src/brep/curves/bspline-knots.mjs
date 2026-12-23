/** Inserts B-spline trim knots while respecting the tolerance for coincident parameters. */
export class BsplineKnotInsertion {
    /**
     * Checks whether a cached span ends beyond the rounding tolerance of the query.
     * One relative epsilon bounds the spacing away from zero for both normal
     * and subnormal parameters when floored at the smallest positive double.
     * Only the narrow band at a knot needs an exact spacing calculation.
     * @param {number} gap Absolute distance computed from the cached span start and length.
     * @param {number} parameter Coordinate of the query on the knot axis.
     * @param {number} last Last parameter of the adaptor's natural interval.
     * @returns {boolean} Whether the gap exceeds the spacing at the smaller parameter magnitude.
     */
    static exceedsKnotEpsilon(gap, parameter, last) {
        const magnitude = Math.min(Math.abs(parameter), Math.abs(last))
        return gap > Math.max(Number.MIN_VALUE, magnitude * Number.EPSILON) || gap > BsplineKnotInsertion.knotComparisonEpsilon(magnitude)
    }

    /**
     * Computes the binary64 spacing in the direction of increasing magnitude.
     * @param {number} value Knot coordinate in parameter space.
     * @returns {number} Spacing, zero at the largest finite magnitude, or negative infinity for infinite inputs.
     */
    static knotComparisonEpsilon(value) {
        const absolute = Math.abs(value)
        // The largest finite magnitude is the endpoint of the spacing calculation.
        // The distance from infinity back to this limit is negative infinity.
        if (absolute >= Number.MAX_VALUE) {
            return absolute === Number.MAX_VALUE ? 0 : -Infinity
        }
        epsilonStorage.setFloat64(0, absolute)
        // Increment the binary64 significand one 32-bit word at a time, carrying into
        // the upper word. This avoids allocating large integers for every span lookup.
        const low = epsilonStorage.getUint32(4) + 1
        epsilonStorage.setUint32(4, low)
        if (low > 0xffffffff) {
            epsilonStorage.setUint32(0, epsilonStorage.getUint32(0) + 1)
        }
        return epsilonStorage.getFloat64(0) - absolute
    }

    /**
     * Raises each trim knot's multiplicity to at least the curve degree.
     * Keep every rational control point in homogeneous coordinates through both insertions
     * so conversion to Cartesian coordinates rounds only once.
     *
     * @param {object} curve Compact knots, multiplicities, poles, optional weights and periodicity.
     * @param {number[]} additions Sorted trim parameters.
     * @param {number} tolerance Maximum parameter difference for coincident knots.
     * @returns {object} Inserted curve descriptor.
     */
    static insertTrimKnots(curve, additions, tolerance) {
        const { degree, periodic, knots, mults } = curve
        const dimension = curve.poles[0]?.length ?? 0
        const poleCount = BsplineKnotInsertion.#insertedPoleCount(degree, periodic, knots, mults, additions, tolerance)
        if (poleCount === curve.poles.length) {
            return curve
        }
        const poles = curve.poles.map((point, index) =>
            curve.weights ? [...point.map((value) => value * curve.weights[index]), curve.weights[index]] : point.slice()
        )
        const newPoles = new Array(poleCount)
        const newKnots = []
        const newMults = []
        let currentKnot = -1
        let newKnot = -1
        let oldPole = 0
        let newPole = 0
        let index = periodic ? -mults[0] : -degree - 1
        let firstMultiplicity = 0
        for (const parameter of additions) {
            const epsilon = Math.max(tolerance, BsplineKnotInsertion.knotComparisonEpsilon(parameter))
            while (currentKnot + 1 < knots.length && knots[currentKnot + 1] - parameter <= epsilon) {
                currentKnot += 1
                newKnot += 1
                newKnots[newKnot] = knots[currentKnot]
                newMults[newKnot] = mults[currentKnot]
                index += mults[currentKnot]
            }
            const activeKnotCount = newKnot + knots.length - currentKnot
            let oldIndex = currentKnot
            let newIndex = newKnot
            let multiplicity = 0
            while (multiplicity < degree && oldIndex + 1 < knots.length) {
                oldIndex += 1
                newIndex += 1
                newKnots[newIndex] = knots[oldIndex]
                newMults[newIndex] = mults[oldIndex]
                multiplicity += mults[oldIndex]
            }
            if (periodic) {
                multiplicity = 0
                oldIndex = knots.length - 1
                newIndex = activeKnotCount - 1
                while (multiplicity < degree && newIndex > newKnot) {
                    newKnots[newIndex] = knots[oldIndex]
                    newMults[newIndex] = mults[oldIndex]
                    multiplicity += mults[oldIndex]
                    oldIndex -= 1
                    newIndex -= 1
                }
                newMults[activeKnotCount - 1] = newMults[0]
            }
            const sameKnot = Math.abs(parameter - newKnots[newKnot]) <= epsilon
            const length = sameKnot ? Math.max(0, degree - newMults[newKnot]) : degree
            let depth = sameKnot ? Math.max(0, degree - newMults[newKnot]) : degree
            if (sameKnot && periodic && (currentKnot === 0 || currentKnot === knots.length - 1)) {
                if (firstMultiplicity === 0) {
                    firstMultiplicity += depth
                }
                depth = 0
            }
            if (depth <= 0) {
                continue
            }
            const local = BsplineKnotInsertion.#localKnots(degree, newKnot, periodic, newKnots.slice(0, activeKnotCount), newMults)
            const needed = Math.min(index + length + 1 - newPole, poles.length - oldPole)
            for (let offset = 0; offset < needed; offset += 1) {
                newPoles[(newPole + offset) % poleCount] = poles[(oldPole + offset) % poles.length]
            }
            oldPole += needed
            newPole += needed
            const scheme = BsplineKnotInsertion.#boorScheme(parameter, degree, local, newPoles.slice(0, newPole), index, length, depth)
            newPole += depth
            let position = index + 1
            for (let offset = 1; offset <= length + depth; offset += 1) {
                newPoles[position] = BsplineKnotInsertion.#boorPole(scheme, offset, length, depth)
                position = (position + 1) % newPole
            }
            index += depth
            if (sameKnot) {
                newMults[newKnot] += depth
            } else {
                newKnot += 1
                newKnots[newKnot] = parameter
                newMults[newKnot] = depth
            }
        }
        for (; oldPole < poles.length; oldPole += 1, newPole += 1) {
            newPoles[newPole % poleCount] = poles[oldPole]
        }
        while (currentKnot + 1 < knots.length) {
            currentKnot += 1
            newKnot += 1
            newKnots[newKnot] = knots[currentKnot]
            newMults[newKnot] = mults[currentKnot]
        }
        newKnots.length = newMults.length = newKnot + 1
        if (firstMultiplicity > 0) {
            const depth = Math.min(firstMultiplicity, degree - newMults[0])
            const length = degree - newMults[0]
            if (depth > 0) {
                const local = BsplineKnotInsertion.#localKnots(degree, 0, true, newKnots, newMults)
                const scheme = BsplineKnotInsertion.#boorScheme(newKnots[0], degree, local, newPoles.slice(0, poleCount - depth), 0, length, depth)
                for (let index = depth; index < length + depth; index += 1) {
                    newPoles[index - depth] = BsplineKnotInsertion.#boorPole(scheme, index, length, depth)
                }
                for (let index = 0; index < depth; index += 1) {
                    newPoles[poleCount - depth + index] = BsplineKnotInsertion.#boorPole(scheme, index, length, depth)
                }
                newMults[0] += depth
                newMults[newMults.length - 1] += depth
            }
        }
        return {
            degree,
            periodic,
            knots: newKnots,
            mults: newMults,
            poles: newPoles.map((point) => (curve.weights ? point.slice(0, dimension).map((value) => value / point[dimension]) : point)),
            weights: curve.weights ? newPoles.map((point) => point[dimension]) : null
        }
    }

    /**
     * Expands the local knot vector on either side of a span, wrapping periodic coordinates by one period.
     * @param {number} degree Number of knot entries needed on each side.
     * @param {number} index Compact knot index at the start of the span.
     * @param {boolean} periodic Whether to continue through the seam.
     * @param {number[]} knots Distinct knot values in increasing order.
     * @param {number[]} mults Repetition count for each distinct knot.
     * @returns {number[]} Local expanded knots in parameter order.
     */
    static #localKnots(degree, index, periodic, knots, mults) {
        const result = new Array(degree * 2)
        const period = knots.at(-1) - knots[0]
        let lower = index
        let upper = index + 1
        let lowerCount = 0
        let upperCount = 0
        let lowerOffset = 0
        let upperOffset = 0
        if (periodic && upper === knots.length) {
            upper = 1
            upperOffset = period
        }
        for (let index = 0; index < degree; index += 1) {
            lowerCount += 1
            if (lowerCount > mults[lower]) {
                lowerCount = 1
                lower -= 1
                if (periodic && lower < 0) {
                    lower = knots.length - 2
                    lowerOffset = period
                }
            }
            if (lower >= 0) {
                result[degree - 1 - index] = knots[lower] - lowerOffset
            }
            upperCount += 1
            if (upperCount > mults[upper]) {
                upperCount = 1
                upper += 1
                if (periodic && upper === knots.length) {
                    upper = 1
                    upperOffset = period
                }
            }
            if (upper < knots.length) {
                result[degree + index] = knots[upper] + upperOffset
            }
        }
        return result
    }

    /**
     * Builds successive de Boor rows in alternating slots so each blend can read both neighbors.
     * @param {number} parameter Knot to insert.
     * @param {number} degree Degree of the input spline.
     * @param {number[]} knots Expanded local knot values.
     * @param {number[][]} poles Control points, homogeneous for rational splines.
     * @param {number} index First contributing pole, wrapping around a periodic seam.
     * @param {number} length Number of gaps between contributing poles.
     * @param {number} depth Number of blending passes.
     * @returns {number[][]} Interleaved rows containing the diagonals needed for the inserted poles.
     */
    static #boorScheme(parameter, degree, knots, poles, index, length, depth) {
        const result = new Array(length * 2 + 1)
        for (let offset = 0; offset <= length; offset += 1) {
            result[offset * 2] = poles[(index + offset) % poles.length].slice()
        }
        for (let step = 0; step < depth; step += 1) {
            let position = step - 1
            for (let offset = step; offset < length; offset += 1) {
                position += 2
                const x = (knots[offset + degree - step] - parameter) / (knots[offset + degree - step] - knots[offset])
                const y = 1 - x
                result[position] = result[position - 1].map((value, axis) => x * value + y * result[position + 1][axis])
            }
        }
        return result
    }

    /**
     * Selects a stored diagonal of the de Boor triangle without recomputing it.
     * @param {number[][]} poles Interleaved rows of control points.
     * @param {number} index Output pole index within the modified region.
     * @param {number} length Number of gaps between contributing poles.
     * @param {number} depth Number of completed blending passes.
     * @returns {number[]} Stored control point at the requested position.
     */
    static #boorPole(poles, index, length, depth) {
        return poles[index <= depth ? index : index <= length ? 2 * index - depth : length + index - depth]
    }

    /**
     * Determines the allocation size for target multiplicities, including periodic endpoint equality.
     * @param {number} degree Degree used as the target multiplicity.
     * @param {boolean} periodic Whether to keep the seam multiplicities equal.
     * @param {number[]} knots Input distinct knots in increasing order.
     * @param {number[]} mults Multiplicities of the input knots.
     * @param {number[]} additions Ordered trim parameters to insert.
     * @param {number} tolerance Maximum parameter difference for coincident knots.
     * @returns {number} Control point count after insertion.
     */
    static #insertedPoleCount(degree, periodic, knots, mults, additions, tolerance) {
        const values = knots.slice()
        const multiplicities = mults.slice()
        for (let addition = 0; addition < additions.length; addition += 1) {
            const parameter = additions[addition]
            const epsilon = Math.max(tolerance, BsplineKnotInsertion.knotComparisonEpsilon(parameter))
            // For allocation, group nearby trim parameters under the first value and count
            // the target multiplicity once. The insertion pass still uses both original values.
            while (addition + 1 < additions.length && Math.abs(parameter - additions[addition + 1]) <= epsilon) {
                addition += 1
            }
            let index = 0
            while (index < values.length && values[index] < parameter - epsilon) {
                index += 1
            }
            if (index < values.length && Math.abs(values[index] - parameter) <= epsilon) {
                multiplicities[index] = Math.max(multiplicities[index], degree)
                if (periodic && (index === 0 || index === values.length - 1)) {
                    multiplicities[0] = multiplicities[multiplicities.length - 1] = multiplicities[index]
                }
            } else {
                values.splice(index, 0, parameter)
                multiplicities.splice(index, 0, degree)
            }
        }
        return multiplicities.reduce((sum, value) => sum + value, 0) - (periodic ? multiplicities[0] : degree + 1)
    }
}

const epsilonStorage = new DataView(new ArrayBuffer(8))

/**
 * Extracts a segment of a nonperiodic clamped B-spline by inserting both trim knots.
 * Use a tolerance of 2e-9 in parameter space, reduced to 1% of the span for narrower trims
 * and bounded below by the representable spacing near the interval endpoints.
 * @param {object} curve Compact knots, multiplicities, control points, degree and optional weights.
 * @param {number} first Clipped first parameter.
 * @param {number} last Clipped last parameter.
 * @returns {object} Segment knots, multiplicities, control points and optional weights.
 */
export function segmentNonperiodicBspline(curve, first, last) {
    const { degree, knots, multiplicities, controlPoints, weights } = curve
    const span = Math.abs(last - first)
    const maximumSegmentTolerance = 2 * (1e-7 * 0.01)
    const segmentTolerance = span < maximumSegmentTolerance ? span * 0.01 : maximumSegmentTolerance
    const epsilon = Math.max(
        segmentTolerance,
        BsplineKnotInsertion.knotComparisonEpsilon(Math.max(Math.abs(first), Math.abs(last), Math.abs(knots[0]), Math.abs(knots.at(-1))))
    )
    const inserted = BsplineKnotInsertion.insertTrimKnots(
        { degree, periodic: false, knots, mults: multiplicities, poles: controlPoints, weights: weights ?? null },
        [first, last],
        epsilon
    )
    /**
     * Selects the following knot when it lies within the insertion tolerance.
     * @param {number} parameter Trim parameter in the original curve domain.
     * @returns {number} Zero-based index of the selected compact knot.
     */
    const locate = (parameter) => {
        let index = 0
        while (index + 1 < inserted.knots.length && inserted.knots[index + 1] <= parameter) {
            index += 1
        }
        index = Math.min(index, inserted.knots.length - 2)
        if (Math.abs(inserted.knots[index + 1] - parameter) <= epsilon) {
            index += 1
        }
        return index
    }
    const lower = locate(first)
    let upper = locate(last)
    if (upper === lower) {
        upper += 1
    }
    const start = inserted.mults.slice(0, lower + 1).reduce((sum, value) => sum + value, 0) - degree - 1
    const end = inserted.mults.slice(0, upper + 1).reduce((sum, value) => sum + value, 0) - degree - 1
    const selectedKnots = inserted.knots.slice(lower, upper + 1)
    const selectedMults = inserted.mults.slice(lower, upper + 1)
    selectedMults[0] = selectedMults[selectedMults.length - 1] = degree + 1
    return {
        knots: selectedKnots,
        multiplicities: selectedMults,
        controlPoints: inserted.poles.slice(start, Math.min(end + 1, inserted.poles.length)),
        weights: inserted.weights?.slice(start, Math.min(end + 1, inserted.poles.length)) ?? null
    }
}

/**
 * Counts distinct knots for sampling. Periodic evaluation extends the knot vector
 * beyond the basis domain, but those repeated spans must not add samples.
 * @param {object} curve B-spline adaptor descriptor.
 * @returns {number} Count of distinct knots in the basis domain.
 */
export function bsplineCompactKnotCount(curve) {
    const knots = new Set(curve.knotVector)
    if (curve.periodic !== true || !Array.isArray(curve.domain)) {
        return knots.size
    }
    let count = 0
    for (const knot of knots) {
        if (knot >= curve.domain[0] && knot <= curve.domain[1]) {
            count += 1
        }
    }
    return count
}
