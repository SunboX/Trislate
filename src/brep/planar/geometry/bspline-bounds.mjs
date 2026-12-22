import { BsplineKnotInsertion } from '../../curves/bspline-knot-insertion.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'

/**
 * Locates a compact knot span with endpoint rounding and last-span selection.
 * @param {number[]} knots Knots used by the operation.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {number} Value.
 */
function knotSpan(knots, parameter) {
    let index = 0
    while (index + 1 < knots.length && knots[index + 1] <= parameter) {
        index += 1
    }
    const epsilon = BsplineKnotInsertion.knotComparisonEpsilon(Math.min(Math.abs(knots.at(-1)), Math.abs(parameter)))
    if (index + 1 < knots.length && Math.abs(parameter - knots[index + 1]) <= epsilon) {
        index += 1
    }
    return Math.min(index, knots.length - 2)
}

/**
 * Rotates the periodic origin and unfolds its endpoint knot wings.
 * @param {{ degree: unknown, knots: unknown[], mults: number[], poles: unknown, weights: unknown }} curve Curve descriptor with the parameterization used by this operation.
 * @param {number} origin Origin used by the operation.
 * @param {boolean} [normalizeRational=true] Whether to normalize rational.
 * @returns {{ degree: unknown, knots: unknown[], mults: unknown[], poles: unknown[], weights: unknown[]|null, periodic: boolean }} Value, or null when unavailable.
 */
function unperiodizeAt(curve, origin, normalizeRational = true) {
    const { degree, knots, mults, poles, weights } = curve
    const period = knots.at(-1) - knots[0]
    const rotatedKnots = [...knots.slice(origin), ...knots.slice(1, origin + 1).map((value) => value + period)]
    const rotatedMults = [...mults.slice(origin), ...mults.slice(1, origin + 1)]
    const poleOffset = mults.slice(1, origin + 1).reduce((sum, value) => sum + value, 0)
    const rotatedPoles = [...poles.slice(poleOffset), ...poles.slice(0, poleOffset)]
    const rotatedWeights = weights ? [...weights.slice(poleOffset), ...weights.slice(0, poleOffset)] : null
    const firstKnots = []
    const firstMults = []
    let sum = rotatedMults[0]
    for (let index = rotatedKnots.length - 2; sum < degree + 1; index -= 1) {
        firstKnots.unshift(rotatedKnots[index] - period)
        firstMults.unshift(rotatedMults[index])
        sum += rotatedMults[index]
    }
    firstMults[0] -= sum - degree - 1
    const lastKnots = []
    const lastMults = []
    sum = rotatedMults.at(-1)
    for (let index = 1; sum < degree + 1; index += 1) {
        lastKnots.push(rotatedKnots[index] + period)
        lastMults.push(rotatedMults[index])
        sum += rotatedMults[index]
    }
    lastMults[lastMults.length - 1] -= sum - degree - 1
    const newKnots = [...firstKnots, ...rotatedKnots, ...lastKnots]
    const newMults = [...firstMults, ...rotatedMults, ...lastMults]
    const count = newMults.reduce((sum, value) => sum + value, 0) - degree - 1
    // Conversion to a nonperiodic spline also evaluates the rational coordinates as polynomials.
    const newPoles = Array.from({ length: count }, (_, index) => {
        const pole = rotatedPoles[index % rotatedPoles.length]
        const weight = rotatedWeights?.[index % rotatedWeights.length]
        return weight === undefined || !normalizeRational ? pole : pole.map((value) => (value * weight) / weight)
    })
    const newWeights = rotatedWeights ? Array.from({ length: count }, (_, index) => rotatedWeights[index % rotatedWeights.length]) : null
    return { degree, knots: newKnots, mults: newMults, poles: newPoles, weights: newWeights, periodic: false }
}

/**
 * Trims by target-multiplicity insertion and a contiguous control-pole slice.
 * @param {{ degree: unknown, periodic: boolean, knots: unknown[], mults: number[], poles: unknown, weights: unknown, domain: unknown[] }} curve Curve descriptor with the parameterization used by this operation.
 * @param {number} first First scalar in the calculation.
 * @param {number} last Last scalar in the calculation.
 * @returns {unknown} Value produced by the current operation.
 */
function segmentPoles(curve, first, last) {
    const magnitude = Math.max(Math.abs(first), Math.abs(last), Math.abs(curve.domain[0]), Math.abs(curve.domain[1]))
    const epsilon = Math.max(1e-9, BsplineKnotInsertion.knotComparisonEpsilon(magnitude))
    let inserted = BsplineKnotInsertion.insertTrimKnots(curve, [first, last], epsilon)
    if (inserted.periodic) {
        let origin = knotSpan(inserted.knots, first)
        if (Math.abs(inserted.knots[origin + 1] - first) <= epsilon) {
            origin += 1
        }
        inserted = unperiodizeAt(inserted, origin)
    }
    let lower = knotSpan(inserted.knots, first)
    let upper = knotSpan(inserted.knots, last)
    if (Math.abs(inserted.knots[lower + 1] - first) <= epsilon) {
        lower += 1
    }
    if (Math.abs(inserted.knots[upper + 1] - last) <= epsilon || upper === lower) {
        upper += 1
    }
    const start = inserted.mults.slice(0, lower + 1).reduce((sum, value) => sum + value, 0) - curve.degree - 1
    const end = inserted.mults.slice(0, upper + 1).reduce((sum, value) => sum + value, 0) - curve.degree - 1
    return inserted.poles.slice(start, Math.min(end + 1, inserted.poles.length))
}

/**
 * Bounds a 2D B-spline by its control hull, accounting for
 * clamping, trim tolerance, rational knot insertion and periodic origin rotation.
 *
 * @param {object} curve Generic B-spline descriptor with expanded knots.
 * @param {number} first Requested first parameter.
 * @param {number} last Requested last parameter.
 * @param {number} [tolerance=1e-7] Bounding-box enlargement.
 * @returns {{min: number[], max: number[]}|null} Bounds or null for invalid input.
 */
export function resolvePlanarBsplineBounds(curve, first, last, tolerance = 1e-7) {
    // Three direct tests replace `[first, last, tolerance].every(Number.isFinite)` without its array.
    if (
        curve?.type !== 'bspline_curve' ||
        !Number.isInteger(curve.degree) ||
        curve.degree < 1 ||
        curve.degree > 25 ||
        !(Number.isFinite(first) && Number.isFinite(last) && Number.isFinite(tolerance)) ||
        last < first ||
        !Array.isArray(curve.knotVector) ||
        !Array.isArray(curve.controlPoints) ||
        curve.controlPoints.length < 2
    ) {
        return null
    }
    const periodic = curve.periodic === true
    // The full-interval control hull needs only the knot summary; the trimmed and point
    // paths below expand the compact knots and multiplicities when they need them.
    const summary = summarizeKnots(curve.knotVector, curve.degree, periodic)
    if (summary === null) {
        return null
    }
    const count = summary.total - (periodic ? summary.firstMultiplicity : curve.degree + 1)
    if (
        summary.distinct < 2 ||
        count !== curve.controlPoints.length ||
        (periodic && summary.firstMultiplicity !== summary.lastMultiplicity) ||
        summary.excessMultiplicity ||
        summary.coincidentKnots ||
        hasInvalidPlanarPole(curve.controlPoints) ||
        (curve.weights && (curve.weights.length !== count || hasInvalidWeight(curve.weights)))
    ) {
        return null
    }
    // A 2D B-spline drops its weight array when neighboring weights do
    // not differ by more than the smallest positive normal double. Its polynomial trim then avoids
    // homogeneous multiplication/division altogether.
    const weights = curve.weights?.some(
        (weight, index) => index > 0 && Math.abs(weight - curve.weights[index - 1]) > 2.2250738585072014e-308
    )
        ? curve.weights
        : null
    let poles = null
    if (first === last) {
        poles = curve.controlPoints.map((point) => point.slice(0, 2))
        let evaluated = { ...curve, weights }
        let parameter = first
        if (periodic) {
            const { knots, mults } = expandKnots(curve.knotVector)
            // Point evaluation uses periodic knot wings without a geometric curve conversion:
            // retain the original poles and weights while unfolding those wings.
            const unfolded = unperiodizeAt({ degree: curve.degree, knots, mults, poles, weights }, 0, false)
            evaluated = {
                ...curve,
                periodic: false,
                weights: unfolded.weights,
                controlPoints: unfolded.poles.map((point) => [...point, 0]),
                knotVector: unfolded.knots.flatMap((value, index) => Array(unfolded.mults[index]).fill(value))
            }
            const period = knots.at(-1) - knots[0]
            if (parameter < knots[0] || parameter > knots.at(-1)) {
                parameter = Math.max(knots[0], parameter + period * Math.ceil((knots[0] - parameter) / period))
            }
        }
        poles = [BsplineCurve.evaluateParametricPosition(evaluated, parameter, { clampParameter: false }).slice(0, 2)]
    } else {
        const domain = periodic ? [summary.firstKnot, summary.lastKnot] : [curve.knotVector[curve.degree], curve.knotVector[count]]
        let lower = Math.max(first, domain[0])
        let upper = Math.min(last, domain[1])
        if (upper < lower) {
            ;[lower, upper] = domain
        }
        if (Math.abs(domain[0] - lower) > 1e-9 || Math.abs(domain[1] - upper) > 1e-9) {
            const { knots, mults } = expandKnots(curve.knotVector)
            const planarPoles = curve.controlPoints.map((point) => point.slice(0, 2))
            poles = segmentPoles({ degree: curve.degree, periodic, knots, mults, poles: planarPoles, weights, domain }, lower, upper)
        } else {
            const hull = boundDenseControlHull(curve.controlPoints, tolerance)
            if (hull !== undefined) {
                return hull
            }
            poles = curve.controlPoints.map((point) => point.slice(0, 2))
        }
    }
    if (poles.length === 0 || poles.some((point) => !point.every(Number.isFinite))) {
        return null
    }
    const min = [Infinity, Infinity]
    const max = [-Infinity, -Infinity]
    for (const point of poles) {
        for (let axis = 0; axis < 2; axis += 1) {
            min[axis] = Math.min(min[axis], point[axis])
            max[axis] = Math.max(max[axis], point[axis])
        }
    }
    const gap = Math.abs(tolerance)
    return { min: min.map((value) => value - gap), max: max.map((value) => value + gap) }
}

/**
 * Validates an expanded knot vector in one pass, in the order and with the arithmetic of the former
 * compact `knots`/`mults` arrays: the scan stops at the first non-finite or decreasing value, a run of
 * equal values forms one multiplicity, and each new distinct knot is tested against
 * `BsplineKnotInsertion.knotComparisonEpsilon` of its predecessor. The summary answers every check those
 * arrays answered without allocating them.
 * @param {unknown[]} knotVector Expanded knot vector of the B-spline, iterated as `for...of` does.
 * @param {number} degree Validated curve degree, an integer from 1 to 25.
 * @param {boolean} periodic Whether the first and last multiplicities are bounded by the degree as well.
 * @returns {{distinct: number, total: number, firstKnot: number, lastKnot: number, firstMultiplicity: number, lastMultiplicity: number, excessMultiplicity: boolean, coincidentKnots: boolean}|null}
 *     Knot summary, or null when a value is not finite or decreases.
 */
function summarizeKnots(knotVector, degree, periodic) {
    let distinct = 0
    let total = 0
    let firstKnot
    let lastKnot
    let firstMultiplicity = 0
    let multiplicity = 0
    let excessMultiplicity = false
    let coincidentKnots = false
    for (const value of knotVector) {
        // `lastKnot` is undefined before the first value, so both comparisons are false, as
        // they were against `knots.at(-1)` of the empty compact array.
        if (!Number.isFinite(value) || value < lastKnot) {
            return null
        }
        total += 1
        if (value === lastKnot) {
            multiplicity += 1
            continue
        }
        if (distinct > 0) {
            // The finished run is not the last one; only the first run of an open curve may exceed the degree.
            if (multiplicity > degree + (!periodic && distinct === 1 ? 1 : 0)) {
                excessMultiplicity = true
            }
            if (value - lastKnot <= BsplineKnotInsertion.knotComparisonEpsilon(lastKnot)) {
                coincidentKnots = true
            }
        } else {
            firstKnot = value
        }
        if (distinct === 1) {
            firstMultiplicity = multiplicity
        }
        distinct += 1
        lastKnot = value
        multiplicity = 1
    }
    if (distinct === 1) {
        firstMultiplicity = multiplicity
    }
    // The last run of an open curve, which may also be its first, allows one extra multiplicity.
    if (distinct > 0 && multiplicity > degree + (!periodic ? 1 : 0)) {
        excessMultiplicity = true
    }
    return {
        distinct,
        total,
        firstKnot,
        lastKnot,
        firstMultiplicity,
        lastMultiplicity: multiplicity,
        excessMultiplicity,
        coincidentKnots
    }
}

/**
 * Compacts an expanded knot vector that `summarizeKnots` accepted into distinct knots and multiplicities.
 * @param {number[]} knotVector Finite non-decreasing expanded knot vector.
 * @returns {{knots: number[], mults: number[]}} Distinct knots in increasing order and their multiplicities.
 */
function expandKnots(knotVector) {
    const knots = []
    const mults = []
    for (const value of knotVector) {
        if (value === knots.at(-1)) {
            mults[mults.length - 1] += 1
        } else {
            knots.push(value)
            mults.push(1)
        }
    }
    return { knots, mults }
}

/**
 * Applies `controlPoints.some((point) => point.length < 2 || !hasFinitePresentPlanarOrdinates(point))`
 * without a callback: the length is read once and holes are skipped.
 * @param {ArrayLike<ArrayLike<number>>} controlPoints Control poles of the curve.
 * @returns {boolean} Whether a present pole has fewer than two slots or a non-finite present planar ordinate.
 */
function hasInvalidPlanarPole(controlPoints) {
    const length = controlPoints.length
    for (let index = 0; index < length; index += 1) {
        if (!(index in controlPoints)) {
            continue
        }
        const point = controlPoints[index]
        if (point.length < 2 || !hasFinitePresentPlanarOrdinates(point)) {
            return true
        }
    }
    return false
}

/**
 * Applies `weights.some((weight) => !Number.isFinite(weight) || weight <= 2.2250738585072014e-308)`
 * without a callback: the length is read once and holes are skipped.
 * @param {ArrayLike<unknown>} weights Rational weights of the curve.
 * @returns {boolean} Whether a present weight is not finite or not above smallest positive normal double.
 */
function hasInvalidWeight(weights) {
    const length = weights.length
    for (let index = 0; index < length; index += 1) {
        if (!(index in weights)) {
            continue
        }
        const weight = weights[index]
        if (!Number.isFinite(weight) || weight <= 2.2250738585072014e-308) {
            return true
        }
    }
    return false
}

/**
 * Checks the first two pole ordinates as `point.slice(0, 2).every(Number.isFinite)` does:
 * a missing ordinate is skipped, while every present ordinate must be finite.
 * @param {ArrayLike<number>} point Control pole with at least two slots.
 * @returns {boolean} Whether all present planar ordinates are finite.
 */
function hasFinitePresentPlanarOrdinates(point) {
    return (!(0 in point) || Number.isFinite(point[0])) && (!(1 in point) || Number.isFinite(point[1]))
}

/**
 * Bounds an untrimmed control hull directly from the stored poles. The result equals the
 * bound of their two-dimensional copies, including the min/max order and the final enlargement.
 * @param {ArrayLike<number>[]} controlPoints Validated poles with finite present planar ordinates.
 * @param {number} tolerance Bounding-box enlargement.
 * @returns {{min: number[], max: number[]}|null|undefined} Bounds, null for an empty hull, or undefined
 *     when a pole lacks a planar ordinate and the general copy path must decide.
 */
function boundDenseControlHull(controlPoints, tolerance) {
    if (controlPoints.length === 0) {
        return null
    }
    let minU = Infinity
    let minV = Infinity
    let maxU = -Infinity
    let maxV = -Infinity
    for (let index = 0; index < controlPoints.length; index += 1) {
        if (!(index in controlPoints)) {
            return undefined
        }
        const point = controlPoints[index]
        if (!(0 in point) || !(1 in point)) {
            return undefined
        }
        const u = point[0]
        const v = point[1]
        minU = Math.min(minU, u)
        maxU = Math.max(maxU, u)
        minV = Math.min(minV, v)
        maxV = Math.max(maxV, v)
    }
    const gap = Math.abs(tolerance)
    return { min: [minU - gap, minV - gap], max: [maxU + gap, maxV + gap] }
}
