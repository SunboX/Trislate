import test from 'node:test'
import assert from 'node:assert/strict'

import { PcurveCopyFactory } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-copy-factory.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'

/**
 * Independent reference: the descriptor-preserving copy compiler before its allocation rewrite.
 * It reads every descriptor up front, builds plans with map/flatMap and Object.fromEntries,
 * and snapshots coordinate rows into a Float64Array.
 */
class ReferenceCopyFactory {
    /**
     * Compiles one exact copy plan.
     * @param {unknown} value Value to snapshot.
     * @param {{bytes: number}|null} [storage=null] Storage estimate.
     * @returns {function(): unknown} Copy factory.
     */
    static create(value, storage = null) {
        if (storage) {
            storage.bytes += 64 + (typeof value === 'string' ? value.length * 2 : 0)
        }
        if (!value || typeof value !== 'object') {
            return () => value
        }
        const array = Array.isArray(value)
        const retain = array ? WorkingUv.createRetainer(value) : null
        if (retain && storage) {
            storage.bytes += 256 + value.length * 24
        }
        const prototype = Object.getPrototypeOf(value)
        const keys = Reflect.ownKeys(value)
        const descriptors = keys.map((key) => Object.getOwnPropertyDescriptor(value, key))
        const extensible = Object.isExtensible(value)
        const frozen = array && !extensible && Object.isFrozen(value)
        const withRetain = (copy) => (retain ? () => retain(copy()) : copy)
        if (
            array &&
            prototype === Array.prototype &&
            (extensible || frozen) &&
            ReferenceCopyFactory.#dense(value, keys, descriptors, frozen)
        ) {
            const items = value.slice()
            if (storage) {
                storage.bytes += 32 + items.length * 8
            }
            if (items.every((item) => !item || typeof item !== 'object')) {
                return withRetain(ReferenceCopyFactory.#denseCopy(items, null, frozen))
            }
            const poles = ReferenceCopyFactory.#rows(items, storage, frozen)
            if (poles) {
                return withRetain(poles)
            }
            if (storage) {
                storage.bytes += 32 + items.length * 8
            }
            const children = items.map((item, index) => {
                if (!item || typeof item !== 'object') {
                    return null
                }
                items[index] = undefined
                return ReferenceCopyFactory.create(item, storage)
            })
            return withRetain(ReferenceCopyFactory.#denseCopy(items, children, frozen))
        }
        const properties = keys.flatMap((key, index) => {
            if (array && key === 'length') {
                return []
            }
            if (storage) {
                storage.bytes += 64 + (typeof key === 'string' ? key.length * 2 : 0)
            }
            const descriptor = descriptors[index]
            if (!descriptor.value || typeof descriptor.value !== 'object') {
                if (storage && typeof descriptor.value === 'string') {
                    storage.bytes += descriptor.value.length * 2
                }
                return [{ key, descriptor, copy: null }]
            }
            const copy = ReferenceCopyFactory.create(descriptor.value, storage)
            const { enumerable, configurable, writable } = descriptor
            return [{ key, descriptor: { enumerable, configurable, writable }, copy }]
        })
        const length = array ? Object.getOwnPropertyDescriptor(value, 'length') : null
        if (!array && extensible && prototype === Object.prototype) {
            const template = Object.fromEntries(properties.map(({ key, descriptor }) => [key, descriptor.value]))
            const children = properties.filter(
                ({ descriptor, copy }) => descriptor.enumerable && descriptor.writable && descriptor.configurable && copy
            )
            const special = properties.filter(
                ({ descriptor }) => !descriptor.enumerable || !descriptor.writable || !descriptor.configurable
            )
            return () => {
                const result = { ...template }
                for (const { key, copy } of children) {
                    result[key] = copy()
                }
                for (const { key, descriptor, copy } of special) {
                    Object.defineProperty(result, key, copy ? { ...descriptor, value: copy() } : descriptor)
                }
                return result
            }
        }
        return withRetain(() => {
            const result = array ? new Array(length.value) : Object.create(prototype)
            for (const { key, descriptor, copy } of properties) {
                Object.defineProperty(result, key, copy ? { ...descriptor, value: copy() } : descriptor)
            }
            if (array) {
                Object.defineProperty(result, 'length', length)
            }
            if (!extensible) {
                Object.preventExtensions(result)
            }
            return result
        })
    }

    /**
     * Snapshots finite two- or three-dimensional rows.
     * @param {unknown[]} rows Row candidates.
     * @param {{bytes: number}|null} storage Storage estimate.
     * @param {boolean} frozen Whether the outer copy is frozen.
     * @returns {(function(): number[][])|null} Row factory or null.
     */
    static #rows(rows, storage, frozen) {
        const width = Array.isArray(rows[0]) ? rows[0].length : 0
        if (width !== 2 && width !== 3) {
            return null
        }
        const coordinates = new Float64Array(rows.length * width)
        let offset = 0
        for (const row of rows) {
            if (
                !Array.isArray(row) ||
                row.length !== width ||
                Object.getPrototypeOf(row) !== Array.prototype ||
                !Object.isExtensible(row) ||
                Reflect.ownKeys(row).length !== width + 1 ||
                !Object.getOwnPropertyDescriptor(row, 'length').writable ||
                WorkingUv.createRetainer(row)
            ) {
                return null
            }
            for (let axis = 0; axis < width; axis += 1) {
                const ordinate = Object.getOwnPropertyDescriptor(row, axis)
                if (!ordinate?.enumerable || !ordinate.configurable || !ordinate.writable || !Number.isFinite(ordinate.value)) {
                    return null
                }
                coordinates[offset++] = ordinate.value
            }
        }
        if (storage) {
            storage.bytes += 96 + coordinates.byteLength
        }
        return () => {
            const result = new Array(coordinates.length / width)
            for (let index = 0, at = 0; index < result.length; index += 1, at += width) {
                result[index] =
                    width === 2 ? [coordinates[at], coordinates[at + 1]] : [coordinates[at], coordinates[at + 1], coordinates[at + 2]]
            }
            return frozen ? Object.freeze(result) : result
        }
    }

    /**
     * Copies a dense array snapshot.
     * @param {unknown[]} items Scalar snapshot.
     * @param {Array<(function(): unknown)|null>|null} children Nested plans.
     * @param {boolean} frozen Whether the copy is frozen.
     * @returns {function(): unknown[]} Dense copy factory.
     */
    static #denseCopy(items, children, frozen) {
        const copy = children ? () => children.map((child, index) => (child ? child() : items[index])) : () => items.slice()
        return frozen ? () => Object.freeze(copy()) : copy
    }

    /**
     * Proves an ordinary dense layout from the up-front descriptors.
     * @param {unknown[]} value Source array.
     * @param {(string|symbol)[]} keys Own keys.
     * @param {PropertyDescriptor[]} descriptors Matching descriptors.
     * @param {boolean} frozen Whether the source is frozen.
     * @returns {boolean} Whether slicing preserves the layout.
     */
    static #dense(value, keys, descriptors, frozen) {
        if (keys.length !== value.length + 1) {
            return false
        }
        const writable = !frozen
        for (let index = 0; index < value.length; index += 1) {
            const descriptor = descriptors[index]
            if (
                keys[index] !== String(index) ||
                !descriptor.enumerable ||
                descriptor.configurable !== writable ||
                descriptor.writable !== writable ||
                !('value' in descriptor)
            ) {
                return false
            }
        }
        return keys[value.length] === 'length' && descriptors[value.length].writable === writable
    }
}

/**
 * Asserts that two independently produced values have the same observable layout: prototype,
 * extensibility, frozen state, own-key order, every descriptor flag, scalar identity under
 * Object.is (so -0 and NaN are distinguished), accessor functions and working-UV provenance.
 * @param {unknown} actual Value produced by the current factory.
 * @param {unknown} expected Value produced by the reference.
 * @param {string} path Location used in failure messages.
 * @returns {void}
 */
function assertSameLayout(actual, expected, path = '$') {
    if (!expected || typeof expected !== 'object') {
        assert.ok(Object.is(actual, expected), `${path}: ${String(actual)} !== ${String(expected)}`)
        return
    }
    assert.ok(actual && typeof actual === 'object', `${path}: expected an object`)
    assert.equal(Array.isArray(actual), Array.isArray(expected), `${path}: array kind`)
    assert.equal(Object.getPrototypeOf(actual), Object.getPrototypeOf(expected), `${path}: prototype`)
    assert.equal(Object.isExtensible(actual), Object.isExtensible(expected), `${path}: extensible`)
    assert.equal(Object.isFrozen(actual), Object.isFrozen(expected), `${path}: frozen`)
    assert.deepEqual(Reflect.ownKeys(actual), Reflect.ownKeys(expected), `${path}: own keys`)
    for (const key of Reflect.ownKeys(expected)) {
        const actualDescriptor = Object.getOwnPropertyDescriptor(actual, key)
        const expectedDescriptor = Object.getOwnPropertyDescriptor(expected, key)
        assert.deepEqual(
            Object.keys(actualDescriptor).sort(),
            Object.keys(expectedDescriptor).sort(),
            `${path}.${String(key)}: descriptor kind`
        )
        for (const flag of ['enumerable', 'configurable', 'writable', 'get', 'set']) {
            assert.equal(actualDescriptor[flag], expectedDescriptor[flag], `${path}.${String(key)}: ${flag}`)
        }
        if ('value' in expectedDescriptor) {
            assertSameLayout(actualDescriptor.value, expectedDescriptor.value, `${path}.${String(key)}`)
        }
    }
    if (Array.isArray(expected)) {
        for (const scale of [
            [1, 1],
            [2, 4]
        ]) {
            assert.deepEqual(WorkingUv.read(actual, scale), WorkingUv.read(expected, scale), `${path}: working UV provenance`)
        }
    }
}

/** Accessor invocations observed by the current test; accessors must never run. */
const ACCESSOR_READS = { count: 0 }

/**
 * Shared accessor and function value, so both factories see the same function identity.
 * @returns {number} Constant value.
 */
function countingGetter() {
    ACCESSOR_READS.count += 1
    return 1
}

/** Synthetic class used to check prototype preservation. */
class SyntheticPoint {}

/**
 * Builds a fresh input, so the reference and the current factory see equal but separate sources.
 * @param {string} name Input variant.
 * @returns {unknown} New source value.
 */
function buildInput(name) {
    const getter = countingGetter
    switch (name) {
        case 'generated pcurve': {
            const pcurve = {
                type: 'bspline_curve',
                degree: 3,
                controlPoints: [
                    [-0, 0.25, 0],
                    [1e-310, -1.5, -0],
                    [Number.MAX_VALUE, 2, 0],
                    [0.1, 0.2, 0.30000000000000004]
                ],
                knotVector: [-0, -0, -0, -0, 1, 1, 1, 1],
                weights: null,
                domain: [-0, 1]
            }
            Object.defineProperty(pcurve, 'projectionEndpointUvs', {
                value: Object.freeze([Object.freeze([0.5, -0]), Object.freeze([1, 2])])
            })
            Object.defineProperty(pcurve, 'endpointLineProjectionState', {
                value: {
                    probes: [
                        [0.1, 0.2],
                        [0.3, -0],
                        [0.5, 0.6],
                        [0.7, 0.8]
                    ],
                    periodicityCorrected: false,
                    endpointProjectionSeeds: [null, null]
                },
                configurable: true
            })
            return pcurve
        }
        case 'straight spline with retained endpoints':
            return {
                type: 'bspline_curve',
                degree: 1,
                controlPoints: [
                    [0.5, 0.25, 0],
                    [0.75, 1, 0]
                ],
                knotVector: [2, 2, 3, 3],
                weights: null,
                domain: [2, 3],
                projectionEndpointUvs: [WorkingUv.create(0.5, 0.25, 1, 1, 2, 4), WorkingUv.create(0.75, 1, 1.5, 4, 2, 4)],
                workingUnitPcurve: { type: 'line', origin: [1, 1, 0], direction: [0.6, 0.8, 0], domain: [2, 3] },
                parameterScaleFactor: [2, 4]
            }
        case 'special scalars':
            return [NaN, Infinity, -Infinity, -0, undefined, null, 'text', true, false, 0n, Symbol.for('pcrv'), getter]
        case 'rows with special ordinates':
            return [
                [NaN, 1],
                [0, Infinity]
            ]
        case 'rows of uneven width':
            return [
                [1, 2],
                [3, 4, 5],
                [6, 7]
            ]
        case 'one- and four-dimensional rows':
            return [[[1], [2]], [[1, 2, 3, 4]]]
        case 'sparse arrays':
            // eslint-disable-next-line no-sparse-arrays
            return { values: [1, , 3], rows: [[1, 2], , [3, 4]], tail: new Array(3) }
        case 'array with named and symbol properties': {
            const array = [
                [1, 2],
                [3, 4]
            ]
            array.label = 'visible'
            Object.defineProperty(array, 'hidden', { value: [5, 6] })
            array[Symbol.for('tag')] = { nested: true }
            return array
        }
        case 'rows with hidden properties': {
            const hidden = [1, 2]
            Object.defineProperty(hidden, 'note', { value: 'hidden' })
            const symbolRow = [3, 4]
            symbolRow[Symbol.iterator] = Array.prototype[Symbol.iterator]
            return [hidden, symbolRow]
        }
        case 'read-only elements and length': {
            const readOnly = [1, 2, 3]
            Object.defineProperty(readOnly, 1, { value: 2, writable: false, enumerable: true, configurable: true })
            const fixed = [4, 5]
            Object.defineProperty(fixed, 0, { value: 4, writable: true, enumerable: true, configurable: false })
            const fixedLength = [6, 7]
            Object.defineProperty(fixedLength, 'length', { writable: false })
            const hiddenElement = [8, 9]
            Object.defineProperty(hiddenElement, 0, { value: 8, writable: true, enumerable: false, configurable: true })
            return [[readOnly], [fixed, fixed], fixedLength, [hiddenElement]]
        }
        case 'accessors are retained, never invoked': {
            const record = { before: 1 }
            Object.defineProperty(record, 'computed', { get: getter, enumerable: true, configurable: true })
            Object.defineProperty(record, 'emptyAccessor', { get: undefined, set: undefined, enumerable: true, configurable: true })
            const array = [1, 2]
            Object.defineProperty(array, 0, { get: getter, enumerable: true, configurable: true })
            const emptyElement = [1, 2]
            Object.defineProperty(emptyElement, 1, { get: undefined, enumerable: true, configurable: true })
            return { record, array, emptyElement, rows: [emptyElement, [3, 4]] }
        }
        case 'own __proto__ and integer-like keys': {
            const record = JSON.parse('{"__proto__": {"x": [1, 2]}, "b": 1, "10": [3, 4], "2": "two", "a": null}')
            record[Symbol.for('s')] = [5, 6]
            return record
        }
        case 'prototypes and extensibility': {
            const instance = Object.assign(new SyntheticPoint(), { x: [1, 2] })
            const bare = Object.assign(Object.create(null), { y: [3, 4], z: 'z' })
            const sealed = Object.seal({ s: [5, 6] })
            const frozenRecord = Object.freeze({ f: [7, 8] })
            const closedArray = Object.preventExtensions([[1, 2]])
            const sealedArray = Object.seal([1, 2])
            return { instance, bare, sealed, frozenRecord, closedArray, sealedArray }
        }
        case 'frozen rows and pairs':
            return {
                frozenRows: Object.freeze([
                    [1, 2],
                    [3, 4]
                ]),
                frozenPairs: Object.freeze([Object.freeze([1, -0]), Object.freeze([NaN, 2])]),
                rowsOfFrozen: [Object.freeze([1, 2]), [3, 4]]
            }
        case 'working UV arrays':
            return {
                single: WorkingUv.create(0.25, 0.5, 0.5, 2, 2, 4),
                rows: [WorkingUv.create(0.1, 0.2, 0.2, 0.8, 2, 4), [0.3, 0.4]],
                frozenRetained: Object.freeze(WorkingUv.create(-0, 1, -0, 4, 2, 4))
            }
        case 'deep nesting':
            return {
                a: [
                    [
                        [1, 2],
                        [3, 4]
                    ],
                    [[5, 6, 7]]
                ],
                b: [{ c: [[8, 9]] }, [null, [10, 11]]],
                fn: getter
            }
        default:
            throw new Error(`unknown input ${name}`)
    }
}

const INPUTS = [
    'generated pcurve',
    'straight spline with retained endpoints',
    'special scalars',
    'rows with special ordinates',
    'rows of uneven width',
    'one- and four-dimensional rows',
    'sparse arrays',
    'array with named and symbol properties',
    'rows with hidden properties',
    'read-only elements and length',
    'accessors are retained, never invoked',
    'own __proto__ and integer-like keys',
    'prototypes and extensibility',
    'frozen rows and pairs',
    'working UV arrays',
    'deep nesting'
]

for (const name of INPUTS) {
    test(`copy factory matches the reference compiler: ${name}`, () => {
        ACCESSOR_READS.count = 0
        const referenceStorage = { bytes: 0 }
        const actualStorage = { bytes: 0 }
        const reference = ReferenceCopyFactory.create(buildInput(name), referenceStorage)
        const actual = PcurveCopyFactory.create(buildInput(name), actualStorage)
        assert.equal(actualStorage.bytes, referenceStorage.bytes, 'storage estimate')

        const first = actual()
        assertSameLayout(first, reference())
        // Every call returns an independent copy: editing one leaves the next unchanged.
        if (first && typeof first === 'object' && Object.isExtensible(first) && !Object.isFrozen(first)) {
            try {
                first.added = 1
            } catch {
                // A copy without an assignable slot stays untouched.
            }
        }
        assertSameLayout(actual(), reference())
        assert.equal(ACCESSOR_READS.count, 0, 'accessors are never invoked')
    })
}

test('copy factory snapshots the source at compile time like the reference', () => {
    const source = buildInput('generated pcurve')
    const twin = buildInput('generated pcurve')
    const actual = PcurveCopyFactory.create(source)
    const reference = ReferenceCopyFactory.create(twin)
    for (const value of [source, twin]) {
        value.controlPoints[0][0] = 42
        value.controlPoints.push([7, 8, 9])
        value.knotVector[0] = -1
        value.degree = 5
    }
    assertSameLayout(actual(), reference())
    assert.equal(actual().controlPoints[0][0], -0)
})

test('copy factory omits caller objects from object-valued property plans', () => {
    const nested = [1, 2, 3]
    const source = { type: 'x', nested, hidden: null }
    Object.defineProperty(source, 'hiddenRows', { value: [[1, 2]], enumerable: false })
    const copy = PcurveCopyFactory.create(source)
    const first = copy()
    assert.notEqual(first.nested, nested)
    assert.deepEqual(first.nested, nested)
    assert.equal(Object.getOwnPropertyDescriptor(first, 'hiddenRows').enumerable, false)
    assert.notEqual(copy().hiddenRows, first.hiddenRows)
})
