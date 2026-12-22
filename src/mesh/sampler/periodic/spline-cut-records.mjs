import { createExactDataTupleKey } from '../../../runtime/exact-data-key.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'

/**
 * Keeps the intersections of working pcurves with shell assembly's periodic grid lines for one mesh operation.
 *
 * Wire splitting along a line consumes only the working 2D curve, its trim, the grid placement and the fixed intersection tolerance.
 * Independent face visits reconstruct those same inputs as new objects, so the records are compared by value:
 * an edited pole, knot or copied range always gets its own solve.
 */
export class SplineCutRecords {
    // Own fields of every interpolated or copied polynomial pcurve, in definition order.
    static #PLAIN_FIELDS = ['type', 'degree', 'controlPoints', 'knotVector', 'weights', 'domain']

    /**
     * Captures the inputs of one intersection query and looks up an earlier identical one.
     * A plain polynomial pcurve is compared number by number in a bucket chosen from a few of them. A rational
     * curve, or one with further fields, uses the complete exact-data key instead. The caller skips this lookup
     * while evaluations are traced.
     * @param {object} curve Working pcurve before its periodic placement.
     * @param {number[]} domain Increasing retained edge range.
     * @param {number} seam U of the cutting line.
     * @param {number} period Span between the two prepared grid joints.
     * @returns {import('./types.mjs').SplineCutQuery|null} Query with its retained intersections, or null when nothing can be retained.
     */
    static find(curve, domain, seam, period) {
        const storage = PcurveCache.getPreparedTransferStorage()
        if (!storage) {
            return null
        }
        const inputs = SplineCutRecords.#plainInputs(curve, domain, seam, period)
        if (inputs) {
            const key = 'periodic-spline-cuts:' + SplineCutRecords.#bucket(inputs)
            const record = storage.get(key)
            return { storage, key, inputs, cuts: record && SplineCutRecords.#sameInputs(record.inputs, inputs) ? record.cuts : null }
        }
        const tuple = createExactDataTupleKey(curve, domain, seam, period)
        if (!tuple) {
            return null
        }
        const key = 'periodic-pcurve-cuts:' + tuple
        return { storage, key, inputs: null, cuts: storage.get(key)?.cuts ?? null }
    }

    /**
     * Retains the intersections of a completed solve. A different query of the same bucket replaces them.
     * @param {import('./types.mjs').SplineCutQuery} query Inputs captured before the solve.
     * @param {{parameter: number, lineParameter: number}[]} cuts Crossings in traversal order, copied for the record.
     * @returns {void}
     */
    static retain(query, cuts) {
        const bytes = query.key.length * 2 + 192 + cuts.length * 96 + (query.inputs ? query.inputs.byteLength : 0)
        query.storage.set(query.key, { inputs: query.inputs, cuts: SplineCutRecords.copy(cuts) }, bytes)
    }

    /**
     * Copies intersections, which callers may extend or relabel.
     * @param {{parameter: number, lineParameter: number}[]} cuts Crossings in traversal order.
     * @returns {{parameter: number, lineParameter: number}[]} Independent crossings in the same order.
     */
    static copy(cuts) {
        return cuts.map((cut) => ({ parameter: cut.parameter, lineParameter: cut.lineParameter }))
    }

    /**
     * Writes the trim, grid and complete polynomial basis into one binary64 list. Periodic placement replaces
     * the third pole coordinate by zero, so the intersection never reads it.
     * @param {object} curve Working pcurve.
     * @param {number[]} domain Edge range.
     * @param {number} seam U of the cutting line.
     * @param {number} period Grid span.
     * @returns {Float64Array|null} Every number the solve reads, or null unless the curve is a plain polynomial B-spline.
     */
    static #plainInputs(curve, domain, seam, period) {
        const { degree, controlPoints, knotVector } = curve
        if (
            curve.type !== 'bspline_curve' ||
            curve.weights !== null ||
            !Array.isArray(controlPoints) ||
            !Array.isArray(knotVector) ||
            !SplineCutRecords.#isPair(curve.domain) ||
            !SplineCutRecords.#isPair(domain) ||
            !SplineCutRecords.#hasPlainFields(curve)
        ) {
            return null
        }
        const inputs = new Float64Array(9 + knotVector.length + 2 * controlPoints.length)
        inputs[0] = domain[0]
        inputs[1] = domain[1]
        inputs[2] = seam
        inputs[3] = period
        inputs[4] = degree
        inputs[5] = curve.domain[0]
        inputs[6] = curve.domain[1]
        inputs[7] = knotVector.length
        inputs[8] = controlPoints.length
        let offset = 9
        for (let index = 0; index < knotVector.length; index += 1) {
            const knot = knotVector[index]
            if (typeof knot !== 'number') {
                return null
            }
            inputs[offset] = knot
            offset += 1
        }
        for (let index = 0; index < controlPoints.length; index += 1) {
            const pole = controlPoints[index]
            if (!Array.isArray(pole) || typeof pole[0] !== 'number' || typeof pole[1] !== 'number') {
                return null
            }
            inputs[offset] = pole[0]
            inputs[offset + 1] = pole[1]
            offset += 2
        }
        return inputs
    }

    /**
     * Tests for an ordinary two-number interval.
     * @param {unknown} interval Candidate interval.
     * @returns {boolean} Whether both limits are plain numbers.
     */
    static #isPair(interval) {
        return Array.isArray(interval) && interval.length === 2 && typeof interval[0] === 'number' && typeof interval[1] === 'number'
    }

    /**
     * Tests that a curve has exactly the fields written by the interpolator, so no other field can reach the solver.
     * @param {object} curve Working pcurve.
     * @returns {boolean} Whether its own enumerable fields are the plain ones in definition order.
     */
    static #hasPlainFields(curve) {
        const keys = Object.keys(curve)
        const plain = SplineCutRecords.#PLAIN_FIELDS
        if (keys.length !== plain.length) {
            return false
        }
        for (let index = 0; index < plain.length; index += 1) {
            if (keys[index] !== plain[index]) {
                return false
            }
        }
        return true
    }

    /**
     * Selects a bucket from the trim, the grid line and a few poles. Equality is always decided by `#sameInputs`.
     * @param {Float64Array} inputs Captured inputs.
     * @returns {number} Bucket number, identical for identical inputs.
     */
    static #bucket(inputs) {
        const poles = 9 + inputs[7]
        const middle = poles + 2 * (inputs[8] >>> 1)
        return (
            inputs[0] +
            3 * inputs[1] +
            5 * inputs[2] +
            7 * inputs[poles] +
            11 * inputs[poles + 1] +
            13 * inputs[middle] +
            17 * inputs[middle + 1]
        )
    }

    /**
     * Compares two captured inputs by SameValue, which keeps signed zeros and NaN distinct from other numbers.
     * @param {Float64Array} first Recorded inputs.
     * @param {Float64Array} second Current inputs.
     * @returns {boolean} Whether both queries describe the same intersection problem.
     */
    static #sameInputs(first, second) {
        if (first.length !== second.length) {
            return false
        }
        for (let index = 0; index < first.length; index += 1) {
            if (!Object.is(first[index], second[index])) {
                return false
            }
        }
        return true
    }
}
