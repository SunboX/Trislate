/** Indexes and compares retained B-spline interpolation factor inputs with a requested system. */
export class InterpolationFactorInputs {
    static #numberStorage = new DataView(new ArrayBuffer(8))

    /**
     * Hashes the numeric inputs of a B-spline interpolation system. Every hit is verified with Object.is, including signed zero.
     * @param {number[][]} arrays Private interpolation inputs.
     * @returns {string|null} Operation-local bucket key, or null for non-finite inputs.
     */
    static hash(arrays) {
        const storage = InterpolationFactorInputs.#numberStorage
        let hash = 2166136261
        for (let arrayIndex = 0; arrayIndex < arrays.length; arrayIndex += 1) {
            const array = arrays[arrayIndex]
            hash = Math.imul(hash ^ array.length, 16777619)
            for (let index = 0; index < array.length; index += 1) {
                const value = array[index]
                if (!Number.isFinite(value)) {
                    return null
                }
                storage.setFloat64(0, value, false)
                hash = Math.imul(hash ^ storage.getUint32(0, false), 16777619)
                hash = Math.imul(hash ^ storage.getUint32(4, false), 16777619)
            }
        }
        return `interpolation-factor-hash:${hash >>> 0}`
    }

    /**
     * Verifies one hash-bucket candidate against the requested interpolation inputs.
     * Retained inputs are slices of arrays whose every index read as a finite number
     * while hashing, so they are dense and an index loop visits every stored value.
     * Object.is keeps signed zeros distinct, as the factored matrix depends on them.
     * @param {number[][]} retained Private input snapshots of a stored factor, in key order; read only.
     * @param {number[][]} requested Requested inputs in the same order; read only.
     * @returns {boolean} Whether every array has the same length and identical values.
     */
    static matches(retained, requested) {
        for (let arrayIndex = 0; arrayIndex < retained.length; arrayIndex += 1) {
            const values = retained[arrayIndex]
            const candidate = requested[arrayIndex]
            if (values.length !== candidate.length) {
                return false
            }
            for (let offset = 0; offset < values.length; offset += 1) {
                if (!Object.is(values[offset], candidate[offset])) {
                    return false
                }
            }
        }
        return true
    }
}
