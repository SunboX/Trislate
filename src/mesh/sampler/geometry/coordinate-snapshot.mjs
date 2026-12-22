/**
 * Compares sampled coordinates with the immutable numeric snapshots retained as their provenance.
 * The checks run on every polygon-node ownership change, so they avoid per-call callbacks.
 */
export class CoordinateSnapshot {
    /**
     * Tests whether every present slot of `values` strictly equals the same slot of `expected`.
     * This is exactly `values.every((value, axis) => value === expected[axis])`: the length is
     * read once, missing slots of `values` are skipped, `0 === -0` holds and NaN never matches.
     * @param {ArrayLike<number>} values Current coordinates, such as a sampled point.
     * @param {ArrayLike<number>} expected Retained coordinate snapshot indexed like `values`.
     * @returns {boolean} Whether the current coordinates still equal the snapshot.
     */
    static matches(values, expected) {
        const length = values.length
        for (let axis = 0; axis < length; axis += 1) {
            if (axis in values && values[axis] !== expected[axis]) {
                return false
            }
        }
        return true
    }

    /**
     * Tests every present slot of `values` against the corresponding retained snapshot slot after
     * dividing that slot by `scale`, exactly as `values.every((value, axis) => value === working[axis] / scale)`.
     * @param {ArrayLike<number>} values Current source-unit coordinates.
     * @param {ArrayLike<number>} working Retained working-unit coordinates.
     * @param {number} scale Working units per source unit.
     * @returns {boolean} Whether every present coordinate equals its converted working coordinate.
     */
    static matchesScaled(values, working, scale) {
        const length = values.length
        for (let axis = 0; axis < length; axis += 1) {
            if (axis in values && values[axis] !== working[axis] / scale) {
                return false
            }
        }
        return true
    }
}
