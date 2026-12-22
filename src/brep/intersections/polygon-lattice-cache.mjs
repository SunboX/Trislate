/**
 * Retains the initial 2D curve polygon lattices built during one wire operation.
 *
 * Edge intersection check runs 2D curve intersection once per adjacent edge pair,
 * so every edge's 2D curve is sampled again for its predecessor and its successor. The uniform lattice
 * and its midpoint deflection depend only on the curve adaptor, the sample count, the trim interval
 * and the tolerance. Reciprocal box refinement starts from that lattice but never changes it.
 *
 * The owner must keep each adaptor's point evaluation a pure function of its parameter while the cache lives,
 * which holds for the retained pcurves of one wire repair pass.
 */
export class CurvePolygonLatticeCache {
    /** @type {Map<object, import('./types.mjs').CurvePolygonLattice[]>} Lattices by curve adaptor identity. */
    #byCurve = new Map()

    /**
     * Finds a lattice sampled with exactly the same inputs.
     * Parameters and tolerance compare with SameValue so that a signed zero or NaN keeps its own entry.
     * @param {object} curve Curve adaptor whose `value` produced the lattice.
     * @param {number} count Lattice node count after the minimum.
     * @param {number[]} range Trim interval `[first, last]` used for the lattice.
     * @param {number} tolerance Intersection tolerance.
     * @returns {import('./types.mjs').CurvePolygonLattice|null} Shared read-only lattice, or null when none was recorded.
     */
    find(curve, count, range, tolerance) {
        const lattices = this.#byCurve.get(curve)
        if (lattices === undefined) {
            return null
        }
        const first = range[0]
        const last = range[1]
        for (let index = 0; index < lattices.length; index += 1) {
            const lattice = lattices[index]
            if (
                lattice.count === count &&
                sameValue(lattice.first, first) &&
                sameValue(lattice.last, last) &&
                sameValue(lattice.tolerance, tolerance)
            ) {
                return lattice
            }
        }
        return null
    }

    /**
     * Records a newly sampled lattice for its curve adaptor.
     * @param {object} curve Curve adaptor whose `value` produced the lattice.
     * @param {import('./types.mjs').CurvePolygonLattice} lattice Lattice whose arrays are no longer written by its producer.
     * @returns {void}
     */
    store(curve, lattice) {
        const lattices = this.#byCurve.get(curve)
        if (lattices === undefined) {
            this.#byCurve.set(curve, [lattice])
        } else {
            lattices.push(lattice)
        }
    }
}

/**
 * Applies the SameValue comparison of Object.is to two numbers without passing them to a builtin,
 * so the optimizing compiler can keep both doubles unboxed.
 * @param {number} first First number.
 * @param {number} second Second number.
 * @returns {boolean} Whether both are the same number, distinguishing +0 from -0 and matching NaN with NaN.
 */
function sameValue(first, second) {
    if (first === second) {
        return first !== 0 || 1 / first === 1 / second
    }
    return first !== first && second !== second
}
