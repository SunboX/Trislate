/** Orders plain number arrays such as edge ranges and cut parameters. */
export class NumericOrder {
    /**
     * Returns the numbers in increasing order in a new array.
     *
     * JavaScript engines keep an array of numbers unboxed until it is converted to a generic array. The result of
     * `Array.prototype.toSorted` is always generic, even for number input. Code that reads both kinds of array makes
     * the engine convert the unboxed ones as well, and everything compiled for them is then discarded. `slice` keeps
     * the unboxed storage and `sort` orders the copy in place, with the same comparison and the same stable order.
     * @param {number[]} values Numbers without gaps. They are not modified.
     * @returns {number[]} New array with the same numbers in increasing order.
     */
    static ascending(values) {
        return values.slice().sort(NumericOrder.#compare)
    }

    /**
     * Compares two numbers for increasing order.
     * @param {number} first Left number.
     * @param {number} second Right number.
     * @returns {number} Negative, zero or positive when the first number is smaller, equal or larger.
     */
    static #compare(first, second) {
        return first - second
    }
}
