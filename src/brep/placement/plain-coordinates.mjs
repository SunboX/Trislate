/**
 * Shape tests and helpers for coordinate arrays on hot transfer and validation paths.
 *
 * For a plain `Array` whose slots are all present, `map` and `reduce` visit the indices in order
 * and `map` creates a plain `Array`. Writing out the two or three components with the same binary64
 * operations is then exactly equivalent while avoiding per-call callbacks. Every other shape keeps
 * the original array method so lengths, missing slots and species-specific results are unchanged.
 */
export class PlainCoordinates {
    /**
     * Tests whether `values` is a plain array with exactly three present slots.
     * @param {unknown} values Candidate 3D coordinate array.
     * @returns {boolean} Whether a three-component literal is exactly equivalent to `values.map`.
     */
    static isTriple(values) {
        return Array.isArray(values) && values.constructor === Array && values.length === 3 && 0 in values && 1 in values && 2 in values
    }

    /**
     * Multiplies each present coordinate by a length factor, in index order. The result equals
     * `values.map((value) => value * factor)`, including its length, missing slots and array type.
     * @param {number[]} values Source coordinates or parameters.
     * @param {number} factor Working units per source unit.
     * @returns {number[]} New scaled array.
     */
    static scale(values, factor) {
        if (!Array.isArray(values) || values.constructor !== Array) {
            // Typed arrays and Array subclasses keep their species-specific map result.
            return values.map((value) => value * factor)
        }
        const length = values.length
        if (length === 3 && 0 in values && 1 in values && 2 in values) {
            return [values[0] * factor, values[1] * factor, values[2] * factor]
        }
        if (length === 2 && 0 in values && 1 in values) {
            return [values[0] * factor, values[1] * factor]
        }
        const result = new Array(length)
        for (let index = 0; index < length; index += 1) {
            if (index in values) {
                result[index] = values[index] * factor
            }
        }
        return result
    }
}
