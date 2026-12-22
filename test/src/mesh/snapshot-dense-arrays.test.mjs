import assert from 'node:assert/strict'
import test from 'node:test'
import { captureMeshRepairSnapshot } from '../helpers/mesh-repair-snapshot.mjs'

/**
 * Reference copy: defines every own property descriptor separately, as the snapshot did before dense
 * arrays and ordinary records were copied in bulk. Maps and sets become plain maps and sets. Arrays become
 * plain arrays whose `length` is assigned. Getters are never invoked.
 * @param {unknown} value Source value.
 * @param {Map<object, object>} copies Copies already made, by source identity.
 * @returns {unknown} Alias-preserving private copy.
 */
function referenceCopy(value, copies) {
    if (!value || typeof value !== 'object') {
        return value
    }
    if (copies.has(value)) {
        return copies.get(value)
    }
    if (value instanceof Map) {
        const copy = new Map()
        copies.set(value, copy)
        for (const [key, entry] of value) {
            copy.set(referenceCopy(key, copies), referenceCopy(entry, copies))
        }
        return copy
    }
    if (value instanceof Set) {
        const copy = new Set()
        copies.set(value, copy)
        for (const entry of value) {
            copy.add(referenceCopy(entry, copies))
        }
        return copy
    }
    const array = Array.isArray(value)
    const copy = array ? [] : Object.create(Object.getPrototypeOf(value))
    copies.set(value, copy)
    for (const key of Reflect.ownKeys(value)) {
        if (array && key === 'length') {
            continue
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if ('value' in descriptor) {
            descriptor.value = referenceCopy(descriptor.value, copies)
        }
        Object.defineProperty(copy, key, descriptor)
    }
    if (array) {
        copy.length = value.length
    }
    return copy
}

/**
 * Compares two object graphs by prototype, own key order, complete descriptors and alias structure.
 * @param {unknown} actual Value produced by the snapshot.
 * @param {unknown} expected Value produced by the reference copy.
 * @param {Map<object, object>} pairs Actual objects already matched with their expected counterpart.
 * @param {Set<object>} sources Source objects that no copy may share.
 * @param {string} path Property path for failure messages.
 * @returns {void}
 */
function assertSameGraph(actual, expected, pairs, sources, path) {
    if (!expected || typeof expected !== 'object') {
        assert.ok(Object.is(actual, expected), `${path}: primitive`)
        return
    }
    assert.equal(typeof actual, 'object', `${path}: object`)
    assert.equal(sources.has(actual), false, `${path}: private identity`)
    if (pairs.has(actual)) {
        assert.equal(pairs.get(actual), expected, `${path}: alias`)
        return
    }
    assert.equal([...pairs.values()].includes(expected), false, `${path}: split alias`)
    pairs.set(actual, expected)
    assert.equal(Object.getPrototypeOf(actual), Object.getPrototypeOf(expected), `${path}: prototype`)
    assert.equal(Array.isArray(actual), Array.isArray(expected), `${path}: array`)
    assert.equal(Object.isExtensible(actual), Object.isExtensible(expected), `${path}: extensible`)
    if (expected instanceof Map || expected instanceof Set) {
        const actualEntries = [...actual.entries()]
        const expectedEntries = [...expected.entries()]
        assert.equal(actualEntries.length, expectedEntries.length, `${path}: size`)
        for (let index = 0; index < expectedEntries.length; index += 1) {
            assertSameGraph(actualEntries[index][0], expectedEntries[index][0], pairs, sources, `${path}<key ${index}>`)
            assertSameGraph(actualEntries[index][1], expectedEntries[index][1], pairs, sources, `${path}<value ${index}>`)
        }
        return
    }
    const keys = Reflect.ownKeys(expected)
    assert.deepEqual(Reflect.ownKeys(actual), keys, `${path}: own key order`)
    for (const key of keys) {
        const actualField = Object.getOwnPropertyDescriptor(actual, key)
        const expectedField = Object.getOwnPropertyDescriptor(expected, key)
        const name = `${path}.${String(key)}`
        assert.equal(actualField.enumerable, expectedField.enumerable, `${name}: enumerable`)
        assert.equal(actualField.configurable, expectedField.configurable, `${name}: configurable`)
        assert.equal('value' in actualField, 'value' in expectedField, `${name}: data property`)
        if ('value' in expectedField) {
            assert.equal(actualField.writable, expectedField.writable, `${name}: writable`)
            assertSameGraph(actualField.value, expectedField.value, pairs, sources, name)
        } else {
            assert.equal(actualField.get, expectedField.get, `${name}: getter`)
            assert.equal(actualField.set, expectedField.set, `${name}: setter`)
        }
    }
}

/**
 * Collects every object reachable from a source graph without invoking getters.
 * @param {unknown} value Source value.
 * @param {Set<object>} seen Objects collected so far; receives the new ones.
 * @returns {Set<object>} The `seen` set.
 */
function collectObjects(value, seen) {
    if (!value || typeof value !== 'object' || seen.has(value)) {
        return seen
    }
    seen.add(value)
    if (value instanceof Map || value instanceof Set) {
        for (const [key, entry] of value.entries()) {
            collectObjects(key, seen)
            collectObjects(entry, seen)
        }
        return seen
    }
    for (const key of Reflect.ownKeys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if ('value' in descriptor) {
            collectObjects(descriptor.value, seen)
        }
    }
    return seen
}

/**
 * Copies a payload through one healer snapshot and returns the private payload of the copied edge.
 * @param {unknown} payload Value attached to the only edge of a one-face component.
 * @returns {unknown} Snapshot copy of `payload`.
 */
function snapshotPayload(payload) {
    const edge = { id: 1, payload }
    const bound = [edge]
    const owner = { faceId: 1, boundEdges: bound, faceBoundEdges: [bound] }
    return captureMeshRepairSnapshot(new Map([[bound, owner]]), new Map([[1, [owner]]]), {}).owners.get(1)[0].faceBoundEdges[0][0].payload
}

/**
 * Asserts that the snapshot copies a payload exactly like the reference and keeps the sources private.
 * @param {unknown} payload Source payload.
 * @returns {unknown} Snapshot copy of `payload`, for further assertions.
 */
function assertReferenceCopy(payload) {
    const sources = collectObjects(payload, new Set())
    const copy = snapshotPayload(payload)
    assertSameGraph(copy, referenceCopy(payload, new Map()), new Map(), sources, 'payload')
    return copy
}

test('dense arrays of objects and mixed values are copied like the descriptor reference', () => {
    const shared = { tolerance: 1e-7, range: [0, 1] }
    /**
     * Shared callback element; functions are their own copies.
     * @returns {number} Constant.
     */
    const callback = () => 1
    const nested = [[0, 1, 2], [3, 4, 5], shared]
    const cyclic = [shared]
    cyclic.push(cyclic, { back: cyclic })
    const payload = [
        [],
        [shared],
        [shared, shared, { again: shared }],
        nested,
        [nested, nested[0], nested[1]],
        [NaN, -0, Infinity, -Infinity, undefined, null, 'text', false, 12n, Symbol.for('heal-dense'), callback],
        [null, { only: 1 }, undefined, [null]],
        cyclic,
        [new Map([[shared, [shared]]]), new Set([shared, nested])],
        Array.from({ length: 40 }, (_, index) => (index % 4 === 0 ? shared : index % 4 === 1 ? [index, -index] : index))
    ]
    const copy = assertReferenceCopy(payload)
    assert.equal(copy[2][0], copy[2][1])
    assert.equal(copy[2][2].again, copy[1][0])
    assert.equal(copy[4][0], copy[3])
    assert.equal(copy[4][1], copy[3][0])
    assert.equal(copy[5][10], callback)
    assert.equal(copy[7][1], copy[7])
    assert.equal(copy[7][2].back, copy[7])
    copy[3][0][0] = 9
    assert.equal(nested[0][0], 0)
    assert.ok(Object.is(copy[5][1], -0))
})

test('arrays with unusual elements, keys or prototypes keep every descriptor and run no accessor', () => {
    let reads = 0
    let writes = 0
    const child = { value: [1, 2, 3] }
    const accessor = [child, child]
    Object.defineProperty(accessor, '1', {
        /**
         * Counts reads of the accessor element.
         * @returns {object} Shared child.
         */
        get() {
            reads += 1
            return child
        },
        enumerable: true,
        configurable: true
    })
    const readOnly = [child, child]
    Object.defineProperty(readOnly, '0', { value: child, writable: false, enumerable: true, configurable: true })
    const hiddenElement = [child, child]
    Object.defineProperty(hiddenElement, '1', { value: child, writable: true, enumerable: false, configurable: true })
    const pinned = [child, child]
    Object.defineProperty(pinned, '0', { value: child, writable: true, enumerable: true, configurable: false })
    // A hole and an extra property give the same own-key count as a dense array.
    const holeAndExtra = [child, , child]
    holeAndExtra.extra = child
    const extra = [child, child]
    extra.label = 'kept'
    const symbolic = [child]
    symbolic[Symbol.for('heal-array-symbol')] = child
    const fixedLength = [child, child]
    Object.defineProperty(fixedLength, 'length', { writable: false })
    /** Array subclass; the descriptor copy turns it into a plain array. */
    class Tagged extends Array {}
    const tagged = Tagged.from([child, child])
    const prototypeless = [child]
    Object.setPrototypeOf(prototypeless, null)
    const payload = [
        accessor,
        readOnly,
        hiddenElement,
        pinned,
        holeAndExtra,
        extra,
        symbolic,
        fixedLength,
        Object.freeze([child, 1]),
        Object.seal([child, 2]),
        Object.preventExtensions([child, 3]),
        tagged,
        prototypeless
    ]
    const copy = assertReferenceCopy(payload)
    assert.equal(reads, 0)
    assert.equal(writes, 0)
    assert.equal(1 in copy[4], false)
    assert.equal(Object.getPrototypeOf(copy[11]), Array.prototype)
    assert.equal(copy[0][0], copy[1][1])
})

test('index accessors inherited from Array.prototype are neither invoked nor copied', () => {
    let reads = 0
    let writes = 0
    const child = { kept: true }
    Object.defineProperty(Array.prototype, '0', {
        /**
         * Counts reads of the inherited index accessor.
         * @returns {null} Never a copied element.
         */
        get() {
            reads += 1
            return null
        },
        /**
         * Counts writes through the inherited index accessor.
         * @returns {void}
         */
        set() {
            writes += 1
        },
        configurable: true
    })
    try {
        const copy = assertReferenceCopy([[child, child], [child], [1, 2]])
        assert.equal(reads, 0)
        assert.equal(writes, 0)
        assert.equal(Object.hasOwn(copy[0], '0'), true)
        assert.equal(Object.hasOwn(copy[1], '0'), true)
        assert.equal(Object.hasOwn(copy[2], '0'), true)
        assert.notEqual(copy[0][0], child)
        assert.equal(copy[0][0], copy[1][0])
    } finally {
        delete Array.prototype[0]
    }
})
