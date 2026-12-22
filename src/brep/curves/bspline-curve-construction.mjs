import { stepIntegerArguments } from '../../step/argument-recovery.mjs'

/** @import { BsplineCurveSource } from './types.mjs' */

/** Validates the knot sequence, degree and control points of a STEP B-spline curve. */
export class BsplineCurveConstruction {
    /** Highest polynomial degree supported by the curve evaluator. */
    static #MAX_DEGREE = 25

    /** Smallest positive normal binary64 number. Rational weights must exceed it. */
    static #RESOLUTION = 2.2250738585072014e-308

    static #bits = new DataView(new ArrayBuffer(8))

    /**
     * Classifies construction failures for a three-dimensional STEP B-spline.
     *
     * Merge coincident knots and cap each multiplicity at degree + 1. A curve needs at least
     * two distinct knots and one remaining pole. The knot vector must predict the supplied pole
     * count. An interior multiplicity above the degree would split the curve into separate pieces.
     * @param {object|null} curve STEP curve entity.
     * @returns {'failure'|'null'|null} Thrown construction error, missing curve, or null when the spline is valid, its lists
     *     cannot be read as numbers, or the entity is another kind of curve.
     */
    static constructionError(curve) {
        const source = BsplineCurveConstruction.#readSource(curve)
        if (!source) {
            return null
        }
        const { degree, poles, implicitKnots, weights } = source
        if (!Number.isInteger(degree)) {
            return null
        }
        // Check the degree before generating a knot sequence for subtypes with implicit knots.
        if (implicitKnots && (degree < 1 || degree > BsplineCurveConstruction.#MAX_DEGREE)) {
            return 'null'
        }
        const merged = BsplineCurveConstruction.#mergeKnots(source)
        if (!merged) {
            return null
        }
        const { multiplicities, count } = merged
        if (count <= 1) {
            return 'null'
        }
        const last = count - 1
        const firstExcess = Math.max(multiplicities[0] - degree - 1, 0)
        const lastExcess = Math.max(multiplicities[last] - degree - 1, 0)
        const poleCount = poles.length - firstExcess - lastExcess
        if (poleCount <= 0) {
            return 'null'
        }
        for (let index = firstExcess; index < poles.length - lastExcess; index += 1) {
            if (!BsplineCurveConstruction.#isSpacePoint(poles[index])) {
                return 'null'
            }
        }
        let sum = 0
        for (let index = 0; index < count; index += 1) {
            multiplicities[index] = Math.min(multiplicities[index], degree + 1)
            sum += multiplicities[index]
        }
        // The periodic form is recognized with the pole count of the file, before the surplus end poles are dropped.
        const periodic =
            sum !== poles.length + degree + 1 && multiplicities[0] === multiplicities[last] && sum - multiplicities[0] === poles.length
        if (
            degree < 1 ||
            degree > BsplineCurveConstruction.#MAX_DEGREE ||
            poleCount < 2 ||
            poleCount !== BsplineCurveConstruction.#computedPoleCount(degree, periodic, multiplicities, count)
        ) {
            return 'failure'
        }
        if (Array.isArray(weights) && weights.length === poles.length) {
            for (let index = firstExcess; index < poles.length - lastExcess; index += 1) {
                if (Number(weights[index]) <= BsplineCurveConstruction.#RESOLUTION) {
                    return 'failure'
                }
            }
        }
        return null
    }

    /**
     * Reads the schema fields that decide the construction, from a plain or a complex instance.
     * @param {object|null} curve STEP curve entity.
     * @returns {BsplineCurveSource|null} Curve fields, or null for another entity or a missing pole list.
     */
    static #readSource(curve) {
        let values = null
        let knots = null
        let weights = null
        let kind = curve?.name
        if (curve?.type === 'complex_entity') {
            kind = null
            for (const part of curve.linkedArgs ?? []) {
                switch (part?.name) {
                    case 'B_SPLINE_CURVE':
                        values = part.linkedArgs
                        break
                    case 'B_SPLINE_CURVE_WITH_KNOTS':
                        kind = part.name
                        knots = part.linkedArgs
                        break
                    case 'UNIFORM_CURVE':
                    case 'QUASI_UNIFORM_CURVE':
                        kind = part.name
                        break
                    case 'RATIONAL_B_SPLINE_CURVE':
                        weights = part.linkedArgs?.[0] ?? null
                        break
                    default:
                        break
                }
            }
        } else if (['B_SPLINE_CURVE_WITH_KNOTS', 'BEZIER_CURVE', 'UNIFORM_CURVE', 'QUASI_UNIFORM_CURVE'].includes(kind)) {
            // A plain instance starts with the inherited name.
            values = stepIntegerArguments(curve.linkedArgs)?.slice(1)
            knots = values?.slice(5)
        }
        if (!kind || !Array.isArray(values?.[1])) {
            return null
        }
        return {
            degree: Number(stepIntegerArguments(values)[0]),
            poles: values[1],
            implicitKnots: kind === 'B_SPLINE_CURVE_WITH_KNOTS' ? null : kind,
            multiplicities: stepIntegerArguments(knots?.[0]),
            knots: knots?.[1],
            weights
        }
    }

    /**
     * Combines multiplicities of consecutive knots within one representable spacing of each other.
     * @param {BsplineCurveSource} source Curve fields, including the subtype used to generate implicit knots.
     * @returns {{multiplicities: number[], count: number}|null} Private multiplicities and their number, or null when the
     *     two lists do not pair up as numbers.
     */
    static #mergeKnots({ degree, poles, implicitKnots, multiplicities, knots }) {
        if (implicitKnots === 'BEZIER_CURVE') {
            return { multiplicities: [degree + 1, degree + 1], count: 2 }
        }
        if (implicitKnots) {
            const uniform = implicitKnots === 'UNIFORM_CURVE'
            const count = uniform ? poles.length + degree + 1 : poles.length - degree + 1
            const implicit = new Array(Math.max(count, 0)).fill(1)
            if (!uniform && count > 1) {
                implicit[0] = degree + 1
                implicit[count - 1] = degree + 1
            }
            return { multiplicities: implicit, count: implicit.length }
        }
        if (!Array.isArray(multiplicities) || !Array.isArray(knots) || multiplicities.length !== knots.length) {
            return null
        }
        const merged = []
        let lastKnot = 0
        for (let index = 0; index < knots.length; index += 1) {
            const knot = Number(knots[index])
            const multiplicity = Number(multiplicities[index])
            if (Number.isNaN(knot) || !Number.isInteger(multiplicity)) {
                return null
            }
            if (index === 0 || knot - lastKnot > BsplineCurveConstruction.#epsilon(lastKnot)) {
                merged.push(multiplicity)
                lastKnot = knot
            } else {
                merged[merged.length - 1] += multiplicity
            }
        }
        return { multiplicities: merged, count: merged.length }
    }

    /**
     * Counts the control points implied by a knot vector, accounting for shared poles at a periodic seam.
     * @param {number} degree Curve degree.
     * @param {boolean} periodic Whether the first and last knot are the same point of a period.
     * @param {number[]} multiplicities Multiplicities of the distinct knots.
     * @param {number} count Number of distinct knots, at least two.
     * @returns {number} Pole count of the knot vector, or zero for a multiplicity outside its limits.
     */
    static #computedPoleCount(degree, periodic, multiplicities, count) {
        const first = multiplicities[0]
        const last = multiplicities[count - 1]
        const endLimit = periodic ? degree : degree + 1
        if (first <= 0 || last <= 0 || first > endLimit || last > endLimit || (periodic && first !== last)) {
            return 0
        }
        let sum = periodic ? first : first + last - degree - 1
        for (let index = 1; index < count - 1; index += 1) {
            if (multiplicities[index] <= 0 || multiplicities[index] > degree) {
                return 0
            }
            sum += multiplicities[index]
        }
        return sum
    }

    /**
     * Checks that the linked Cartesian control point has three coordinates.
     * @param {object|null} point Linked control point.
     * @returns {boolean} Whether the point has space coordinates.
     */
    static #isSpacePoint(point) {
        return point?.name === 'CARTESIAN_POINT' && Array.isArray(point.linkedArgs?.[1]) && point.linkedArgs[1].length >= 3
    }

    /**
     * Measures the distance from the absolute knot value to the next larger binary64 number.
     * @param {number} value Knot value.
     * @returns {number} Positive spacing.
     */
    static #epsilon(value) {
        const magnitude = Math.abs(value)
        if (!Number.isFinite(magnitude)) {
            return Infinity
        }
        BsplineCurveConstruction.#bits.setFloat64(0, magnitude)
        BsplineCurveConstruction.#bits.setBigUint64(0, BsplineCurveConstruction.#bits.getBigUint64(0) + 1n)
        return BsplineCurveConstruction.#bits.getFloat64(0) - magnitude
    }
}
