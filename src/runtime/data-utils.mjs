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

/** Handles lists whose length follows the size of a model, such as its faces or the nodes of a mesh. */
export class LongLists {
    /**
     * Appends the values of a list one after the other. `push(...values)` would put all of them on the stack at once,
     * which a list of a hundred thousand faces overflows.
     * @template T
     * @param {T[]} target List that receives the values.
     * @param {Iterable<T>} values Values in their new order.
     * @returns {void}
     */
    static append(target, values) {
        for (const value of values) {
            target.push(value)
        }
    }

    /**
     * Finds the smallest value, like `Math.min(...values)` for a short list.
     * @param {Iterable<number>} values Coordinates or other numbers.
     * @returns {number} Smallest value, NaN if one of the values is NaN, or Infinity for an empty list.
     */
    static minimum(values) {
        let result = Infinity
        for (const value of values) {
            result = Math.min(result, value)
        }
        return result
    }

    /**
     * Finds the largest value, like `Math.max(...values)` for a short list.
     * @param {Iterable<number>} values Coordinates or other numbers.
     * @returns {number} Largest value, NaN if one of the values is NaN, or -Infinity for an empty list.
     */
    static maximum(values) {
        let result = -Infinity
        for (const value of values) {
            result = Math.max(result, value)
        }
        return result
    }

    /**
     * Sorts the values into groups, like `Map.groupBy`. Node.js 20 and the browsers of 2023 do not have that function.
     * @template K, T
     * @param {Iterable<T>} values Values in their order.
     * @param {(value: T) => K} readKey Reads the key of a value, once for each of them.
     * @returns {Map<K, T[]>} Values of every key in their order. The keys follow the order of their first values.
     */
    static group(values, readKey) {
        const groups = new Map()
        for (const value of values) {
            const key = readKey(value)
            const group = groups.get(key)
            if (group) {
                group.push(value)
            } else {
                groups.set(key, [value])
            }
        }
        return groups
    }
}

// Numeric words are emitted in a fixed byte order; the scratch never retains caller data.
// It holds up to four binary64 values so one run of adjacent numbers becomes one string.
const numberStorage = new DataView(new ArrayBuffer(32))
const numberTag = 'n'.charCodeAt(0)

// Array headers 'a<length>:' for the short arrays that dominate geometry descriptors
// (ordinates, UV pairs, small pole rows). Longer arrays build the same text on demand.
const arrayPrefixes = Array.from({ length: 32 }, (_, length) => 'a' + length + ':')

/**
 * Encodes exact plain data without allocating another descriptor tree.
 * Tags distinguish scalar types, strings carry UTF-16 lengths, numbers contain
 * four fixed-width binary64 words, and containers carry element/property counts.
 * This is a lossless cache witness, independent of geometry tolerances.
 * @param {unknown} value Complete plain-data input.
 * @returns {string|null} Collision-free key, or null for unsafe data.
 */
export function createExactDataKey(value) {
    try {
        // Four preallocated path slots cover ordinary descriptor nesting; deeper paths grow the stack.
        return exactKey(value, [null, null, null, null], 0)
    } catch {
        return null
    }
}

/**
 * Encodes a private argument tuple with the same representation as an ordinary array.
 * Caller-owned nested arrays still retain sparse slots, hidden fields and symbols.
 * @param {...unknown} values Complete independent inputs.
 * @returns {string|null} Exact tuple key, or null for unsafe data.
 */
export function createExactDataTupleKey(...values) {
    return encodeDataTuple(values)
}

/**
 * Encodes tuple fields in order. An operation can register read-only objects with a null key
 * to compute their complete encoding on first use. All other inputs are inspected on every call.
 * @param {unknown[]} values Ordered fields of a newly constructed argument tuple.
 * @param {WeakMap<object,string|null>|null} [readOnlyKeys=null] Keys for objects owned by the operation.
 * @returns {string|null} The same exact tuple encoding, or null for uncacheable input.
 */
export function encodeDataTuple(values, readOnlyKeys = null) {
    try {
        // Every field starts its own path at depth 0, so one stack serves the whole tuple.
        const ancestors = [null, null, null, null]
        let result = values.length < arrayPrefixes.length ? arrayPrefixes[values.length] : 'a' + values.length + ':'
        for (let index = 0; index < values.length; index += 1) {
            const value = values[index]
            if (readOnlyKeys && value !== null && typeof value === 'object' && readOnlyKeys.has(value)) {
                let key = readOnlyKeys.get(value)
                if (key === null) {
                    key = exactKey(value, ancestors, 0)
                    readOnlyKeys.set(value, key)
                }
                result += key
            } else {
                result += exactKey(value, ancestors, 0)
            }
        }
        return result + 'p0:'
    } catch {
        return null
    }
}

/**
 * Writes the tag and binary64 words of one scalar into a string.
 * All NaN payloads share one representation. Signed zero and all other bit patterns remain distinct.
 * @param {number} value Numeric value.
 * @returns {string} One tag and four big-endian UTF-16 words.
 */
function numberKey(value) {
    numberStorage.setFloat64(0, Number.isNaN(value) ? NaN : value, false)
    return String.fromCharCode(
        numberTag,
        numberStorage.getUint16(0),
        numberStorage.getUint16(2),
        numberStorage.getUint16(4),
        numberStorage.getUint16(6)
    )
}

/**
 * Writes the tags and binary64 words of one to four adjacent numbers into a single string.
 * The text equals the concatenation of the scalar encodings in argument order, so grouping
 * never changes a key. Only the first `count` arguments are read. The shared scratch is
 * filled and consumed inside this call; no caller code runs in between.
 * @param {number} count Number of leading arguments to encode, from 1 to 4.
 * @param {number} first First numeric value.
 * @param {number} second Second numeric value; ignored when `count` is below 2.
 * @param {number} third Third numeric value; ignored when `count` is below 3.
 * @param {number} fourth Fourth numeric value; ignored when `count` is below 4.
 * @returns {string} One tag and four big-endian UTF-16 words per encoded value.
 */
function numberRunKey(count, first, second, third, fourth) {
    if (count === 1) {
        return numberKey(first)
    }
    const storage = numberStorage
    storage.setFloat64(0, Number.isNaN(first) ? NaN : first, false)
    storage.setFloat64(8, Number.isNaN(second) ? NaN : second, false)
    if (count === 2) {
        return String.fromCharCode(
            numberTag,
            storage.getUint16(0),
            storage.getUint16(2),
            storage.getUint16(4),
            storage.getUint16(6),
            numberTag,
            storage.getUint16(8),
            storage.getUint16(10),
            storage.getUint16(12),
            storage.getUint16(14)
        )
    }
    storage.setFloat64(16, Number.isNaN(third) ? NaN : third, false)
    if (count === 3) {
        return String.fromCharCode(
            numberTag,
            storage.getUint16(0),
            storage.getUint16(2),
            storage.getUint16(4),
            storage.getUint16(6),
            numberTag,
            storage.getUint16(8),
            storage.getUint16(10),
            storage.getUint16(12),
            storage.getUint16(14),
            numberTag,
            storage.getUint16(16),
            storage.getUint16(18),
            storage.getUint16(20),
            storage.getUint16(22)
        )
    }
    storage.setFloat64(24, Number.isNaN(fourth) ? NaN : fourth, false)
    return String.fromCharCode(
        numberTag,
        storage.getUint16(0),
        storage.getUint16(2),
        storage.getUint16(4),
        storage.getUint16(6),
        numberTag,
        storage.getUint16(8),
        storage.getUint16(10),
        storage.getUint16(12),
        storage.getUint16(14),
        numberTag,
        storage.getUint16(16),
        storage.getUint16(18),
        storage.getUint16(20),
        storage.getUint16(22),
        numberTag,
        storage.getUint16(24),
        storage.getUint16(26),
        storage.getUint16(28),
        storage.getUint16(30)
    )
}

/**
 * Serializes all own data properties in stored order without invoking hooks.
 * Explicit lengths make scalar words and arbitrary strings unambiguous; array
 * holes and extra properties remain distinct from ordinary indexed values.
 * @param {unknown} value Current scalar or container.
 * @param {object[]} ancestors Path stack owned by one key computation. Slots below `depth` hold the
 * containers that enclose `value`; a container is stored at `depth` while its children are encoded.
 * Slots at and above `depth` are stale leftovers of finished siblings and are never read.
 * @param {number} depth Number of enclosing containers on the active path.
 * @returns {string} Exact self-delimiting encoding.
 * @throws {TypeError} For a cycle, class instance, function, bigint, symbol, accessor or symbol key.
 * @private
 */
function exactKey(value, ancestors, depth) {
    if (value === undefined) {
        return 'u'
    }
    if (value === null) {
        return 'l'
    }
    if (typeof value === 'number') {
        return numberKey(value)
    }
    if (typeof value === 'boolean') {
        return value ? 't' : 'f'
    }
    if (typeof value === 'string') {
        return 's' + value.length + ':' + value
    }
    if (typeof value !== 'object') {
        throw new TypeError('Uncacheable descriptor')
    }
    const array = Array.isArray(value)
    if (!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
        throw new TypeError('Uncacheable descriptor')
    }
    // Descriptor nesting is a few levels deep, so scanning the active path replaces a hash set.
    // The depth argument defines the path; returning or throwing needs no cleanup.
    for (let level = 0; level < depth; level += 1) {
        if (ancestors[level] === value) {
            throw new TypeError('Uncacheable descriptor')
        }
    }
    ancestors[depth] = value
    if (array) {
        return arrayKey(value, ancestors, depth + 1)
    }
    const keys = Reflect.ownKeys(value)
    let result = 'o' + keys.length + ':'
    for (const key of keys) {
        if (typeof key !== 'string') {
            throw new TypeError('Uncacheable symbol key')
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (!('value' in descriptor)) {
            throw new TypeError('Uncacheable accessor')
        }
        result += 's' + key.length + ':' + key + exactKey(descriptor.value, ancestors, depth + 1)
    }
    return result
}

/**
 * Encodes array slots in index order, including holes, followed by all remaining own properties.
 * @param {unknown[]} value Array currently on the active path.
 * @param {object[]} ancestors Path stack of the current key computation; see `exactKey`.
 * @param {number} depth Number of containers on the active path, including `value`.
 * @returns {string} The complete array key.
 * @throws {TypeError} If the array includes an accessor, symbol key or other uncacheable data.
 */
function arrayKey(value, ancestors, depth) {
    let result = value.length < arrayPrefixes.length ? arrayPrefixes[value.length] : 'a' + value.length + ':'
    let ownEntryCount = 0
    // Coordinates, knots and poles contain adjacent numbers. Up to four of them wait in locals
    // and become one string, instead of one temporary string and one concatenation per ordinate.
    let pendingCount = 0
    let pending0 = 0
    let pending1 = 0
    let pending2 = 0
    for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, index)
        if (descriptor) {
            if (!('value' in descriptor)) {
                throw new TypeError('Uncacheable accessor')
            }
            ownEntryCount += 1
            const element = descriptor.value
            if (typeof element === 'number') {
                if (pendingCount === 0) {
                    pending0 = element
                    pendingCount = 1
                } else if (pendingCount === 1) {
                    pending1 = element
                    pendingCount = 2
                } else if (pendingCount === 2) {
                    pending2 = element
                    pendingCount = 3
                } else {
                    result += numberRunKey(4, pending0, pending1, pending2, element)
                    pendingCount = 0
                }
                continue
            }
        }
        if (pendingCount !== 0) {
            result += numberRunKey(pendingCount, pending0, pending1, pending2, 0)
            pendingCount = 0
        }
        result += descriptor ? exactKey(descriptor.value, ancestors, depth) : 'h'
    }
    if (pendingCount !== 0) {
        result += numberRunKey(pendingCount, pending0, pending1, pending2, 0)
    }
    const keys = Reflect.ownKeys(value)
    if (ownEntryCount === value.length && keys.length === value.length + 1) {
        return result + 'p0:'
    }
    let extraProperties = ''
    let count = 0
    for (const key of keys) {
        if (typeof key !== 'string') {
            throw new TypeError('Uncacheable symbol key')
        }
        const index = Number(key)
        if (key === 'length' || (Number.isInteger(index) && index >= 0 && index < value.length && String(index) === key)) {
            continue
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (!('value' in descriptor)) {
            throw new TypeError('Uncacheable accessor')
        }
        count += 1
        extraProperties += 's' + key.length + ':' + key + exactKey(descriptor.value, ancestors, depth)
    }
    return result + 'p' + count + ':' + extraProperties
}

/**
 * Checks live Node diagnostic flags without querying descriptors for unrelated environment variables.
 * Node enumerates process.env through an interceptor. Only matching, enumerable names can
 * enable a trace. The browser importer also runs in workers without a process global.
 * @param {string} tracePrefix Prefix of trace names relevant to this operation. DEBUG_ names always apply.
 * @param {Record<string, string>|undefined} [environment=globalThis.process?.env] Current diagnostic settings.
 * @returns {boolean} True when an enumerable own diagnostic flag has a nonempty value.
 */
export function hasDiagnosticFlag(tracePrefix, environment = globalThis.process?.env) {
    if (environment) {
        for (const key of Object.getOwnPropertyNames(environment)) {
            if (
                (key.startsWith('DEBUG_') || key.startsWith(tracePrefix)) &&
                Object.prototype.propertyIsEnumerable.call(environment, key) &&
                environment[key]
            ) {
                return true
            }
        }
    }
    return false
}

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

/** Keeps the values of a periodic scale, such as angles, in their order around the period to find the closest ones. */
export class PeriodicOrder {
    /** @type {Float64Array} Values in ascending order, moved into the first period. */
    #places
    /** @type {number[]} Index of each of them in the original list. */
    #indexes
    #period

    /**
     * Sorts the values.
     * @param {number[]} values Finite values in any period.
     * @param {number} period Positive length of the period.
     */
    constructor(values, period) {
        this.#period = period
        const wrapped = values.map((value) => this.#wrap(value))
        this.#indexes = [...wrapped.keys()].sort((first, second) => wrapped[first] - wrapped[second])
        this.#places = Float64Array.from(this.#indexes, (index) => wrapped[index])
    }

    /**
     * Visits all values from the closest to the farthest. Several values at the same distance come in any order.
     * @param {number} value Place in any period from which the distances are measured.
     * @yields {{index: number, distance: number}} Index in the original list, and the shorter way to it around the period.
     */
    *listClosest(value) {
        const places = this.#places
        const count = places.length
        const place = this.#wrap(value)
        let above = 0
        for (let limit = count; above < limit;) {
            const middle = (above + limit) >>> 1
            if (places[middle] < place) {
                above = middle + 1
            } else {
                limit = middle
            }
        }
        let below = above - 1
        for (let visited = 0; visited < count; visited += 1) {
            // Both walks go on in the neighboring period when they reach an end of the list.
            const belowGap = below >= 0 ? place - places[below] : place - places[below + count] + this.#period
            const aboveGap = above < count ? places[above] - place : places[above - count] - place + this.#period
            if (belowGap < aboveGap) {
                yield { index: this.#indexes[(below + count) % count], distance: belowGap }
                below -= 1
            } else {
                yield { index: this.#indexes[above % count], distance: aboveGap }
                above += 1
            }
        }
    }

    /**
     * Moves a value into the first period.
     * @param {number} value Value in any period.
     * @returns {number} Equivalent value from 0 up to the period.
     */
    #wrap(value) {
        const wrapped = value % this.#period
        return wrapped < 0 ? wrapped + this.#period : wrapped
    }
}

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
