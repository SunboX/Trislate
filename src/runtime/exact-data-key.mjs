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
