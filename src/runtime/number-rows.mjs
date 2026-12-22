/**
 * Keeps rows of numbers in the engine's unboxed storage.
 *
 * Engines store an array of numbers as plain binary64 values, and every other array as references. A few
 * operations return references for numbers too, `Array.prototype.toSorted` among them. The difference is
 * invisible to the program but spreads: an indexed read that meets both storage forms is compiled to convert
 * the unboxed row it reads, so one referenced pair that reaches a shared vector helper turns the points,
 * axes and poles of the whole import into arrays of separately allocated numbers. Pcurve intervals, points
 * and poles therefore have to stay unboxed from the place that creates them.
 */
export class NumberRows {
    /**
     * Tells rows of numbers from lists with other values before a caller walks the list. The walk then reads
     * only lists of references. `every` reads each slot itself, so this test converts nothing.
     * @param {unknown[]} values Dense list. An empty list counts as a row, since no slot needs a visit.
     * @returns {boolean} Whether every slot holds a number.
     */
    static isRow(values) {
        return values.every(NumberRows.#isNumber)
    }

    /**
     * Tests one slot.
     * @param {unknown} value Slot of a list.
     * @returns {boolean} Whether the slot holds a number.
     */
    static #isNumber(value) {
        return typeof value === 'number'
    }
}
