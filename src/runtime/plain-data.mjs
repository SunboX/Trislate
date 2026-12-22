/** Compares data that one importer run owns, without encoding it. */
export class PlainData {
    /**
     * Compares two values with the relation of `createExactDataKey`: scalars agree by value including signed zero,
     * records by their own keys in stored order, and data without a key, such as a function, agrees with nothing.
     * Both values must come from the importer, whose arrays have neither holes nor further properties.
     * @param {unknown} first First value.
     * @param {unknown} second Second value.
     * @returns {boolean} Whether both values have the same exact key.
     */
    static equals(first, second) {
        return PlainData.#equalValues(first, second, [])
    }

    /**
     * Compares two values below the containers on the active path.
     * @param {unknown} first First value.
     * @param {unknown} second Second value.
     * @param {object[]} ancestors Containers of `first` on the active path; unchanged on return.
     * @returns {boolean} Whether both values agree.
     */
    static #equalValues(first, second, ancestors) {
        if (first === null || typeof first !== 'object') {
            return !['function', 'symbol', 'bigint'].includes(typeof first) && Object.is(first, second)
        }
        if (second === null || typeof second !== 'object' || ancestors.includes(first)) {
            return false
        }
        const array = Array.isArray(first)
        if (array !== Array.isArray(second)) {
            return false
        }
        ancestors.push(first)
        const equal = array ? PlainData.#equalArrays(first, second, ancestors) : PlainData.#equalRecords(first, second, ancestors)
        ancestors.pop()
        return equal
    }

    /**
     * Compares two arrays element by element.
     * @param {unknown[]} first First array, already on the active path.
     * @param {unknown[]} second Second array.
     * @param {object[]} ancestors Containers on the active path, including `first`.
     * @returns {boolean} Whether all elements agree.
     */
    static #equalArrays(first, second, ancestors) {
        if (first.length !== second.length) {
            return false
        }
        for (let index = 0; index < first.length; index += 1) {
            const value = first[index]
            // Coordinates, knots and weights are numbers and need no path.
            if (typeof value === 'number' ? !Object.is(value, second[index]) : !PlainData.#equalValues(value, second[index], ancestors)) {
                return false
            }
        }
        return true
    }

    /**
     * Compares two records, including hidden fields such as a retained projection state.
     * @param {object} first First record, already on the active path.
     * @param {object} second Second record.
     * @param {object[]} ancestors Containers on the active path, including `first`.
     * @returns {boolean} Whether both are plain records with the same keys in the same order and equal values.
     */
    static #equalRecords(first, second, ancestors) {
        if (!PlainData.#isPlainRecord(first) || !PlainData.#isPlainRecord(second)) {
            return false
        }
        const keys = Reflect.ownKeys(first)
        const otherKeys = Reflect.ownKeys(second)
        if (keys.length !== otherKeys.length) {
            return false
        }
        for (let index = 0; index < keys.length; index += 1) {
            const key = keys[index]
            if (typeof key !== 'string' || key !== otherKeys[index] || !PlainData.#equalValues(first[key], second[key], ancestors)) {
                return false
            }
        }
        return true
    }

    /**
     * Tests for a record without behavior of its own.
     * @param {object} record Object other than an array.
     * @returns {boolean} Whether its prototype is the ordinary one or null.
     */
    static #isPlainRecord(record) {
        const prototype = Object.getPrototypeOf(record)
        return prototype === Object.prototype || prototype === null
    }
}
