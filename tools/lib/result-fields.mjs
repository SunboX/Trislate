import { isDeepStrictEqual, types } from 'node:util'

/** @import { ComparisonReport } from './types.mjs' */

const descriptorAttributes = ['enumerable', 'configurable', 'writable', 'get', 'set']

/**
 * Lists exact metadata differences by field path, retaining missing values and signed zero distinctions.
 * @param {unknown} source Imported value.
 * @param {unknown} reference Expected value.
 * @param {string} [field=''] Current metadata path, empty for the root.
 * @param {ComparisonReport} [report] Existing accumulator or a fresh empty report by default.
 * @returns {ComparisonReport} Updated counts with up to 50 mismatch samples.
 */
export function valueDifferences(source, reference, field = '', report = { count: 0, samples: [] }) {
    if (isDeepStrictEqual(source, reference)) {
        return report
    }
    const numericViews =
        ArrayBuffer.isView(source) &&
        ArrayBuffer.isView(reference) &&
        source.constructor === reference.constructor &&
        typeof source.length === 'number'
    if ((Array.isArray(source) && Array.isArray(reference)) || numericViews) {
        if (source.length !== reference.length) {
            valueDifferences(source.length, reference.length, `${field}.length`, report)
        }
        for (let index = 0; index < Math.max(source.length, reference.length); index += 1) {
            if (!Object.is(source[index], reference[index])) {
                valueDifferences(source[index], reference[index], `${field}[${index}]`, report)
            }
        }
    } else if (source !== null && reference !== null && typeof source === 'object' && typeof reference === 'object') {
        for (const key of new Set([...Object.keys(source), ...Object.keys(reference)])) {
            valueDifferences(source[key], reference[key], field ? `${field}.${key}` : key, report)
        }
    } else {
        recordValueDifference(source, reference, field, report)
    }
    return report
}

/**
 * Records a value mismatch while preserving the sign of zero in JSON diagnostic output.
 * @param {unknown} source Imported value.
 * @param {unknown} reference Expected value.
 * @param {string} path Field path within the result.
 * @param {ComparisonReport} report Mismatch total and bounded sample list to update.
 * @param {boolean} [owned=false] Distinguish an undefined property from a missing field.
 * @returns {void}
 */
function recordValueDifference(source, reference, path, report, owned = false) {
    report.count++
    if (report.samples.length < 50) {
        report.samples.push({
            path,
            source: owned ? publicDiagnosticValue(source) : (source ?? null),
            reference: owned ? publicDiagnosticValue(reference) : (reference ?? null),
            ...(source === undefined ? { [owned ? 'sourceUndefined' : 'sourceMissing']: true } : {}),
            ...(reference === undefined ? { [owned ? 'referenceUndefined' : 'referenceMissing']: true } : {}),
            ...(typeof source === 'number' && typeof reference === 'number' ? { delta: source - reference } : {}),
            ...(Object.is(source, -0) ? { sourceNegativeZero: true } : {}),
            ...(Object.is(reference, -0) ? { referenceNegativeZero: true } : {})
        })
    }
}

/**
 * Checks whether a result member is a plain metadata record.
 * @param {unknown} value Candidate record.
 * @returns {boolean} True for ordinary or null-prototype objects.
 */
function isPlainRecord(value) {
    if (value === null || typeof value !== 'object') {
        return false
    }
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

/**
 * Whether the ordinary importer JSON digest can be computed without invoking user code or expanding a sparse array.
 * The exact comparator still checks omitted accessors, sparse slots and non-JSON metadata using descriptors.
 * @param {*} value Candidate value for the JSON digest or diagnostic sample.
 * @param {Set<object>} [ancestors] Active recursion path, empty by default. Sibling references are permitted.
 * @returns {boolean} Whether built-in JSON serialization is passive for this object graph.
 */
export function canSerializePublicData(value, ancestors = new Set()) {
    if (value === null || typeof value !== 'object') {
        return typeof value !== 'function' && typeof value !== 'bigint'
    }
    if (types.isProxy(value) || ancestors.has(value)) {
        return false
    }
    const array = Array.isArray(value)
    if (array ? Object.getPrototypeOf(value) !== Array.prototype : !isPlainRecord(value)) {
        return false
    }
    // JSON.stringify reads toJSON, including inherited and non-enumerable overrides.
    for (let owner = value; owner; owner = Object.getPrototypeOf(owner)) {
        const hook = Object.getOwnPropertyDescriptor(owner, 'toJSON')
        if (!hook) {
            continue
        }
        if (!('value' in hook) || typeof hook.value === 'function') {
            return false
        }
        break
    }
    const keys = array ? null : Object.keys(value)
    const count = array ? Object.getOwnPropertyDescriptor(value, 'length').value : keys.length
    ancestors.add(value)
    let safe = true
    for (let index = 0; index < count; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, array ? index : keys[index])
        if (!descriptor || !('value' in descriptor) || !canSerializePublicData(descriptor.value, ancestors)) {
            safe = false
            break
        }
    }
    ancestors.delete(value)
    return safe
}

/**
 * Provides a passive JSON diagnostic when the original member would invoke code or fail to serialize.
 * @param {unknown} value Value to display in the report.
 * @returns {unknown} JSON-compatible data or a printable label for an unsafe value.
 */
function publicDiagnosticValue(value) {
    if (typeof value === 'bigint' || typeof value === 'symbol') {
        return String(value)
    }
    if (canSerializePublicData(value)) {
        return value ?? null
    }
    return Array.isArray(value) ? '[array]' : `[${typeof value}]`
}

/**
 * Formats a record field path without losing punctuation or symbol identity in its label.
 * @param {string} path Field path within the result.
 * @param {PropertyKey} key Property name, symbol or numeric slot.
 * @param {boolean} [array=false] Use index notation for canonical array keys.
 * @returns {string} Qualified field path.
 */
function recordFieldPath(path, key, array = false) {
    if (typeof key === 'number' || (array && typeof key === 'string' && String(key >>> 0) === key && Number(key) < 0xffffffff)) {
        return `${path}[${key}]`
    }
    if (typeof key === 'symbol') {
        return `${path}[${String(key)}]`
    }
    if (!/^[A-Za-z_$][\w$]*$/.test(key)) {
        return `${path}[${JSON.stringify(key)}]`
    }
    return path ? `${path}.${key}` : key
}

/**
 * Records a field owned by just one public record, including non-enumerable and symbol fields.
 * @param {object} record Record owning the field.
 * @param {PropertyKey} key Name or index of the missing property.
 * @param {string} path Field path within the result.
 * @param {'source'|'reference'} missingSide Which result omits the field.
 * @param {ComparisonReport} report Mismatch total and bounded sample list to update.
 * @returns {void}
 */
function missingPublicField(record, key, path, missingSide, report) {
    report.count++
    if (report.samples.length >= 50) {
        return
    }
    const descriptor = Object.getOwnPropertyDescriptor(record, key)
    const value = 'value' in descriptor ? publicDiagnosticValue(descriptor.value) : '[accessor]'
    report.samples.push({
        path: recordFieldPath(path, key, Array.isArray(record)),
        source: missingSide === 'source' ? null : value,
        reference: missingSide === 'reference' ? null : value,
        [`${missingSide}Missing`]: true
    })
}

/**
 * Compares arrays and records through their own property descriptors without reading accessors.
 * @param {unknown} source Imported value.
 * @param {unknown} reference Expected value.
 * @param {string} path Field path within the result.
 * @param {ComparisonReport} report Mismatch total and bounded sample list to update.
 * @param {WeakMap<object, WeakSet<object>>} seen Pairs already visited, updated to handle shared and cyclic data.
 * @returns {void}
 */
export function comparePublicValues(source, reference, path, report, seen) {
    if (Object.is(source, reference)) {
        return
    }
    if (!source || !reference || typeof source !== 'object' || typeof reference !== 'object') {
        recordValueDifference(source, reference, path, report, true)
        return
    }
    const array = Array.isArray(source)
    const record = isPlainRecord(source)
    if (array !== Array.isArray(reference) || record !== isPlainRecord(reference)) {
        recordValueDifference(source, reference, path, report, true)
        return
    }
    if (!array && !record) {
        if (!isDeepStrictEqual(source, reference)) {
            const count = report.count
            valueDifferences(source, reference, path, report)
            if (count === report.count) {
                recordValueDifference(source, reference, path, report, true)
            }
        }
        return
    }
    let peers = seen.get(source)
    if (peers?.has(reference)) {
        return
    }
    if (!peers) {
        seen.set(source, (peers = new WeakSet()))
    }
    peers.add(reference)
    if (Object.getPrototypeOf(source) !== Object.getPrototypeOf(reference)) {
        report.count++
        if (report.samples.length < 50) {
            report.samples.push({ path: path || '$', kind: 'prototype' })
        }
    }
    if (array) {
        comparePublicArrays(source, reference, path, report, seen)
        return
    }

    comparePublicFields(source, reference, Reflect.ownKeys(source), Reflect.ownKeys(reference), path, report, seen)
}

/**
 * Compares field presence, order, data values and accessor identity using descriptors only.
 * @param {object} source Imported record or array.
 * @param {object} reference Corresponding expected record or array.
 * @param {(string|symbol)[]} sourceKeys Ordered source fields to compare.
 * @param {(string|symbol)[]} referenceKeys Corresponding reference fields.
 * @param {string} path Field path within the result.
 * @param {ComparisonReport} report Mismatch total and bounded sample list to update.
 * @param {WeakMap<object, WeakSet<object>>} seen Pairs already visited, updated to handle shared and cyclic data.
 * @param {number} [orderOffset=0] Number of preceding fields already checked.
 * @returns {void}
 */
function comparePublicFields(source, reference, sourceKeys, referenceKeys, path, report, seen, orderOffset = 0) {
    if (sourceKeys.length !== referenceKeys.length || sourceKeys.some((key, index) => key !== referenceKeys[index])) {
        for (const key of sourceKeys) {
            if (!Object.hasOwn(reference, key)) {
                missingPublicField(source, key, path, 'reference', report)
            }
        }
        for (const key of referenceKeys) {
            if (!Object.hasOwn(source, key)) {
                missingPublicField(reference, key, path, 'source', report)
            }
        }
        // Compare the relative order of the shared fields, so a single insertion only reports the missing key.
        const sharedSource = sourceKeys.filter((key) => Object.hasOwn(reference, key))
        const sharedReference = referenceKeys.filter((key) => Object.hasOwn(source, key))
        const index = sharedSource.findIndex((key, position) => key !== sharedReference[position])
        if (index >= 0) {
            report.count++
            if (report.samples.length < 50) {
                report.samples.push({
                    path: path || '$',
                    kind: 'property-order',
                    index: orderOffset + index,
                    source: String(sharedSource[index]),
                    reference: String(sharedReference[index])
                })
            }
        }
    }
    for (const key of sourceKeys) {
        if (Object.hasOwn(reference, key)) {
            comparePublicField(source, reference, key, path, report, seen)
        }
    }
}

/**
 * Checks the descriptors of a shared property, including numeric slots and the array length.
 * @param {object} source Imported record or array.
 * @param {object} reference Corresponding expected record or array.
 * @param {PropertyKey} key Field present in both records.
 * @param {string} path Field path within the result.
 * @param {ComparisonReport} report Mismatch total and bounded sample list to update.
 * @param {WeakMap<object, WeakSet<object>>} seen Pairs already visited, updated to handle shared and cyclic data.
 * @returns {void}
 */
function comparePublicField(source, reference, key, path, report, seen) {
    const left = Object.getOwnPropertyDescriptor(source, key)
    const right = Object.getOwnPropertyDescriptor(reference, key)
    const leftData = 'value' in left
    const rightData = 'value' in right
    const sameValue = leftData && rightData && Object.is(left.value, right.value)
    // Dense geometry typically consists of millions of matching plain numbers. Only form a diagnostic
    // path or visit a child after the descriptors or the stored values actually differ.
    if (sameValue && left.writable === right.writable && left.enumerable === right.enumerable && left.configurable === right.configurable) {
        return
    }
    const attribute = leftData !== rightData ? 'kind' : descriptorAttributes.find((name) => left[name] !== right[name])
    if (!attribute && (!leftData || sameValue)) {
        return
    }
    const field = recordFieldPath(path, key, Array.isArray(source))
    if (attribute) {
        report.count++
        if (report.samples.length < 50) {
            report.samples.push({
                path: field,
                kind: 'property-descriptor',
                attribute,
                source: descriptorAttribute(left, attribute),
                reference: descriptorAttribute(right, attribute)
            })
        }
    }
    if (leftData && rightData && !sameValue) {
        comparePublicValues(left.value, right.value, field, report, seen)
    }
}

/**
 * Describes a descriptor mismatch in JSON without calling either object's getter or setter.
 * @param {PropertyDescriptor} descriptor Descriptor returned by the owning object.
 * @param {string} attribute Name of a descriptor attribute or `kind` for the property category.
 * @returns {string|boolean|null} Printable function name, property category, flag or null for a missing accessor.
 */
function descriptorAttribute(descriptor, attribute) {
    if (attribute === 'kind') {
        return 'value' in descriptor ? 'data' : 'accessor'
    }
    if (attribute === 'get' || attribute === 'set') {
        const fn = descriptor[attribute]
        return fn ? Object.getOwnPropertyDescriptor(fn, 'name')?.value || '[anonymous function]' : null
    }
    return descriptor[attribute]
}

/**
 * Discovers own array fields, including hidden string and symbol metadata. For a dense ordinary array
 * numeric keys precede the own length property; discard that temporary key list before inspecting its peer.
 * @param {unknown[]} array Public data array.
 * @returns {{length: number, extras?: (string|symbol)[], keys?: (string|symbol)[]}} Dense array extras or all sparse keys.
 */
function publicArrayFields(array) {
    const length = Object.getOwnPropertyDescriptor(array, 'length').value
    const keys = Reflect.ownKeys(array)
    if (!types.isProxy(array) && length < keys.length && keys[length] === 'length') {
        return { length, extras: keys.slice(length + 1) }
    }
    return { length, keys }
}

/**
 * Visits dense numeric descriptors one at a time and enumerates only populated properties of sparse arrays.
 * @param {unknown[]} source Imported array.
 * @param {unknown[]} reference Expected array.
 * @param {string} path Field path within the result.
 * @param {ComparisonReport} report Mismatch total and bounded sample list to update.
 * @param {WeakMap<object, WeakSet<object>>} seen Pairs already visited, updated to handle shared and cyclic data.
 * @returns {void}
 */
function comparePublicArrays(source, reference, path, report, seen) {
    const left = publicArrayFields(source)
    const right = publicArrayFields(reference)
    if (left.keys || right.keys) {
        comparePublicFields(
            source,
            reference,
            left.keys ?? Reflect.ownKeys(source),
            right.keys ?? Reflect.ownKeys(reference),
            path,
            report,
            seen
        )
        return
    }
    const common = Math.min(left.length, right.length)
    for (let index = 0; index < common; index++) {
        comparePublicField(source, reference, index, path, report, seen)
    }
    for (let index = common; index < left.length; index++) {
        missingPublicField(source, index, path, 'reference', report)
    }
    for (let index = common; index < right.length; index++) {
        missingPublicField(reference, index, path, 'source', report)
    }
    comparePublicField(source, reference, 'length', path, report, seen)
    comparePublicFields(source, reference, left.extras, right.extras, path, report, seen, common + 1)
}
