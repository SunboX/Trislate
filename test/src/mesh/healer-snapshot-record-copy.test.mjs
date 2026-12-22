import assert from 'node:assert/strict'
import test from 'node:test'
import { captureMeshRepairSnapshot } from '../helpers/mesh-repair-snapshot.mjs'

/**
 * Reference copy: defines every own property descriptor separately, as the snapshot did before
 * ordinary records were copied by object spread. Getters are never invoked.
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
    if (expected instanceof Map) {
        const actualEntries = [...actual]
        const expectedEntries = [...expected]
        assert.equal(actualEntries.length, expectedEntries.length, `${path}: map size`)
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
    if (value instanceof Map) {
        for (const [key, entry] of value) {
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
 * @param {unknown} payload Records attached to the only edge of a one-face component.
 * @returns {unknown} Snapshot copy of `payload`.
 */
function snapshotPayload(payload) {
    const edge = { id: 1, payload }
    const bound = [edge]
    const owner = { faceId: 1, boundEdges: bound, faceBoundEdges: [bound] }
    return captureMeshRepairSnapshot(new Map([[bound, owner]]), new Map([[1, [owner]]]), {}).owners.get(1)[0].faceBoundEdges[0][0].payload
}

test('ordinary records are copied exactly like the descriptor-by-descriptor reference', () => {
    const shared = { tolerance: 1e-7, range: [0, 1] }
    const wide = {}
    for (let index = 0; index < 40; index += 1) {
        wide[`field${index}`] = index % 3 === 0 ? shared : index
    }
    wide[7] = 'integer keys come first'
    wide[2] = shared
    wide[Symbol.for('healer-record-test')] = { nested: shared }
    const cyclic = { name: 'cycle', children: [] }
    cyclic.self = cyclic
    cyclic.children.push({ parent: cyclic, sibling: shared }, { parent: cyclic, list: [cyclic, shared, { deep: cyclic }] })
    const extensionsPrevented = Object.preventExtensions({ a: shared, b: 2 })
    const payload = [
        {},
        { only: 1 },
        {
            nan: NaN,
            negativeZero: -0,
            missing: undefined,
            nothing: null,
            text: 'x',
            big: 12n,
            flag: false
        },
        { first: shared, second: shared, third: { again: shared } },
        wide,
        cyclic,
        extensionsPrevented,
        new Map([
            [shared, { value: shared }],
            ['plain', { other: 1 }]
        ])
    ]
    const sources = collectObjects(payload, new Set())
    const copy = snapshotPayload(payload)
    assertSameGraph(copy, referenceCopy(payload, new Map()), new Map(), sources, 'payload')
    // The source graph stays untouched and independent of its copy.
    copy[3].first.tolerance = 5
    copy[4].field1 = 'changed'
    assert.equal(shared.tolerance, 1e-7)
    assert.equal(wide.field1, 1)
    assert.equal(copy[3].second.tolerance, 5)
    assert.equal(copy[5].self, copy[5])
    assert.equal(copy[5].children[1].list[2].deep, copy[5])
})

test('records with unusual descriptors keep every descriptor and run no accessor', () => {
    let reads = 0
    let writes = 0
    const child = { value: [1, 2, 3] }
    const getter = { before: child, after: child }
    Object.defineProperty(getter, 'lazy', {
        /**
         * Counts reads of the accessor property.
         * @returns {{value: number[]}} The shared child record.
         */
        get() {
            reads += 1
            return child
        },
        /**
         * Counts writes to the accessor property.
         * @returns {void}
         */
        set() {
            writes += 1
        },
        enumerable: true,
        configurable: true
    })
    const emptyAccessor = { before: child }
    Object.defineProperty(emptyAccessor, 'inert', {
        get: undefined,
        set: undefined,
        enumerable: true,
        configurable: true
    })
    const readOnly = { a: child }
    Object.defineProperty(readOnly, 'fixed', {
        value: child,
        writable: false,
        enumerable: true,
        configurable: true
    })
    const hidden = { a: child }
    Object.defineProperty(hidden, 'secret', {
        value: child,
        writable: true,
        enumerable: false,
        configurable: true
    })
    const pinned = { a: child }
    Object.defineProperty(pinned, 'kept', {
        value: child,
        writable: true,
        enumerable: true,
        configurable: false
    })
    const shadowing = { a: child }
    Object.defineProperties(shadowing, {
        toString: {
            value: child,
            writable: true,
            enumerable: true,
            configurable: true
        },
        constructor: {
            value: child,
            writable: true,
            enumerable: true,
            configurable: true
        },
        ['__proto__']: {
            value: child,
            writable: true,
            enumerable: true,
            configurable: true
        }
    })
    const bare = Object.assign(Object.create(null), { a: child, b: 1 })
    /** Record type with an inherited accessor, used to verify that class instances keep their prototype. */
    class Measured {
        /**
         * @param {object} value Shared child record.
         */
        constructor(value) {
            this.value = value
        }

        /**
         * @returns {object} Never read by a copy.
         */
        get derived() {
            reads += 1
            return this.value
        }
    }
    const inherited = Symbol('inherited setter')
    const intercepted = { a: child, [inherited]: child }
    const payload = [
        getter,
        emptyAccessor,
        readOnly,
        hidden,
        pinned,
        shadowing,
        bare,
        new Measured(child),
        Object.freeze({ a: child, b: 1 }),
        Object.seal({ a: child, b: 1 }),
        intercepted
    ]
    Object.defineProperty(Object.prototype, inherited, {
        /**
         * Counts writes to the accessor property.
         * @returns {void}
         */
        set() {
            writes += 1
        },
        configurable: true
    })
    try {
        const sources = collectObjects(payload, new Set())
        const copy = snapshotPayload(payload)
        assertSameGraph(copy, referenceCopy(payload, new Map()), new Map(), sources, 'payload')
        assert.equal(reads, 0)
        assert.equal(writes, 0)
        assert.equal(Object.hasOwn(copy[10], inherited), true)
        assert.equal(copy[5].__proto__, copy[0].before)
        assert.equal(Object.getPrototypeOf(copy[5]), Object.prototype)
    } finally {
        delete Object.prototype[inherited]
    }
})
