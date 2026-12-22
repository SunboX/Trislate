import { NumberRows } from '../../../runtime/number-rows.mjs'

/** Layout token of a number stored in the numeric stream. */
const NUMBER = -1
/** Layout token of an array with any other slot than numbers, followed by its length and its slots. */
const ARRAY = -2
/** Layout token of a dense row of numbers, followed by its length. */
const NUMBERS = -3
/** Layout token of a record, followed by its property count. */
const RECORD = -4
/** Layout token of an array hole. */
const HOLE = -5
/** Layout token of a string, followed by the string. */
const TEXT = -6
/** Deepest supported nesting. A pcurve needs four levels; the limit also rejects cycles. */
const DEPTH_LIMIT = 32

/**
 * Keeps the complete stored pcurves, intervals and endpoint identities of one wire as flat numbers.
 *
 * Wire gap repair runs on the wire's curve on a surface handles. A later replay may only borrow
 * the tolerances of that moment when it presents the same coefficients, so the snapshot copies every value
 * and compares it bit by bit. Coordinates go into one number array and the structure around them into a
 * second one, which avoids a text encoding of every pole. Values agree as under `Object.is`: signed zeros
 * differ and all NaN payloads are one value. Records are compared with all own properties in stored order,
 * arrays with their length and every slot.
 *
 * A snapshot is an immutable plain record. Topology records that carry it are copied property by property
 * and can be sent to a mesh worker, which an instance with private state would not survive.
 */
export class WirePcurveSnapshot {
    /**
     * Copies the inputs of one wire.
     * @param {object[]} edges Oriented edge occurrences with `id`, vertex identities and endpoint coordinates.
     * @param {object[][]} chains Samples of each edge; the first one carries the stored pcurve.
     * @returns {import('./types.mjs').WirePcurveValues|null} Independent snapshot, or null when a value is not plain data.
     */
    static capture(edges, chains) {
        const values = { numbers: [], layout: [] }
        return new SnapshotVisitor(values, true).visitWire(edges, chains) ? values : null
    }

    /**
     * Compares a wire with a snapshot without copying the wire.
     * @param {import('./types.mjs').WirePcurveValues|null|undefined} values Snapshot, or nothing when none could be taken.
     * @param {object[]} edges Oriented edge occurrences of the replayed wire.
     * @param {object[][]} chains Samples of each replayed edge.
     * @returns {boolean} Whether every captured value is unchanged. Missing snapshots and data that cannot be captured never match.
     */
    static matches(values, edges, chains) {
        return Boolean(values) && new SnapshotVisitor(values, false).visitWire(edges, chains)
    }
}

/** Walks the inputs of one wire and either stores them or compares them with stored ones. */
class SnapshotVisitor {
    #numbers
    #layout
    #recording
    #numberIndex = 0
    #layoutIndex = 0

    /**
     * Starts at the first value of a snapshot.
     * @param {import('./types.mjs').WirePcurveValues} values Empty record to fill, or a complete snapshot that is only read.
     * @param {boolean} recording Whether to store the visited values instead of comparing them.
     */
    constructor(values, recording) {
        this.#numbers = values.numbers
        this.#layout = values.layout
        this.#recording = recording
    }

    /**
     * Visits all inputs of the wire in one fixed order.
     * @param {object[]} edges Edge occurrences.
     * @param {object[][]} chains Samples per edge.
     * @returns {boolean} Whether all values were stored or equal the stored ones.
     */
    visitWire(edges, chains) {
        if (!this.#token(edges.length)) {
            return false
        }
        for (let index = 0; index < edges.length; index += 1) {
            const edge = edges[index]
            const chain = chains[index]
            const first = chain?.[0]
            if (
                !this.#visit(edge.id, 0) ||
                !this.#visit(edge.startVertexId, 0) ||
                !this.#visit(edge.endVertexId, 0) ||
                !this.#visit(edge.start, 0) ||
                !this.#visit(edge.end, 0) ||
                !this.#visit(first?.parameter, 0) ||
                !this.#visit(chain?.at(-1)?.parameter, 0) ||
                !this.#visit(first?.pcurve, 0)
            ) {
                return false
            }
        }
        return this.#recording || this.#layoutIndex === this.#layout.length
    }

    /**
     * Stores or compares one value with everything below it.
     * @param {unknown} value Scalar, array or record.
     * @param {number} depth Number of containers around the value.
     * @returns {boolean} Whether the value is plain data and, in a comparison, unchanged.
     */
    #visit(value, depth) {
        if (typeof value === 'number') {
            return this.#token(NUMBER) && this.#number(value)
        }
        if (value === null || value === undefined || typeof value === 'boolean') {
            return this.#token(value)
        }
        if (typeof value === 'string') {
            return this.#token(TEXT) && this.#token(value)
        }
        if (typeof value !== 'object' || depth >= DEPTH_LIMIT) {
            return false
        }
        return Array.isArray(value) ? this.#visitArray(value, depth) : this.#visitRecord(value, depth)
    }

    /**
     * Stores or compares the slots of an array.
     *
     * Rows of numbers and lists of other values are read by separate loops, because one indexed read of both
     * would convert the rows of the retained pcurves, see `NumberRows`.
     * @param {unknown[]} values Pole row, knot sequence, or a list of those.
     * @param {number} depth Number of containers around the array.
     * @returns {boolean} Whether every slot is plain data and unchanged.
     */
    #visitArray(values, depth) {
        const length = values.length
        // The row test skips holes, which are compared by the general loop.
        if (length > 0 && NumberRows.isRow(values) && !hasHole(values)) {
            return this.#token(NUMBERS) && this.#token(length) && this.#visitNumbers(values)
        }
        if (!this.#token(ARRAY) || !this.#token(length)) {
            return false
        }
        for (let index = 0; index < length; index += 1) {
            const value = values[index]
            if (!(value === undefined && !(index in values) ? this.#token(HOLE) : this.#visit(value, depth + 1))) {
                return false
            }
        }
        return true
    }

    /**
     * Stores or compares a row without any structure besides its length.
     * @param {number[]} values Dense row of numbers.
     * @returns {boolean} Whether every number is unchanged.
     */
    #visitNumbers(values) {
        for (let index = 0; index < values.length; index += 1) {
            if (!this.#number(values[index])) {
                return false
            }
        }
        return true
    }

    /**
     * Stores or compares the own properties of a record without calling accessors.
     * @param {object} record Pcurve descriptor or its projection state.
     * @param {number} depth Number of containers around the record.
     * @returns {boolean} Whether the record has only string-named data properties and all of them are unchanged.
     */
    #visitRecord(record, depth) {
        const prototype = Object.getPrototypeOf(record)
        if (prototype !== Object.prototype && prototype !== null) {
            return false
        }
        const keys = Reflect.ownKeys(record)
        if (!this.#token(RECORD) || !this.#token(keys.length)) {
            return false
        }
        for (const key of keys) {
            if (typeof key !== 'string' || !this.#token(key)) {
                return false
            }
            const property = Object.getOwnPropertyDescriptor(record, key)
            if (!('value' in property) || !this.#visit(property.value, depth + 1)) {
                return false
            }
        }
        return true
    }

    /**
     * Stores or compares one coordinate, knot, weight or parameter.
     * @param {number} value Current number.
     * @returns {boolean} True while recording; otherwise whether the stored number is the same value.
     */
    #number(value) {
        if (this.#recording) {
            this.#numbers.push(value)
            return true
        }
        const index = this.#numberIndex
        if (index >= this.#numbers.length) {
            return false
        }
        this.#numberIndex = index + 1
        const stored = this.#numbers[index]
        return value === stored ? value !== 0 || 1 / value === 1 / stored : value !== value && stored !== stored
    }

    /**
     * Stores or compares one element of the structure: a token, a length, a slot index, a property name or a scalar.
     * @param {number|string|boolean|null|undefined} value Current element.
     * @returns {boolean} True while recording; otherwise whether the stored element is the same.
     */
    #token(value) {
        if (this.#recording) {
            this.#layout.push(value)
            return true
        }
        const index = this.#layoutIndex
        this.#layoutIndex = index + 1
        return index < this.#layout.length && this.#layout[index] === value
    }
}

/**
 * Looks for missing slots without reading any slot.
 * @param {unknown[]} values Array whose present slots are numbers.
 * @returns {boolean} Whether a slot is missing.
 */
function hasHole(values) {
    for (let index = 0; index < values.length; index += 1) {
        if (!(index in values)) {
            return true
        }
    }
    return false
}
