import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { createCachedFileReader } from '../../../src/browser/cached-file-reader.mjs'
import { prepareImportResultTransfer, restoreImportResultArrays } from '../../../src/browser/import-result-transfer.mjs'
import { IndexedDbImportCache } from '../../../src/browser/indexed-db-import-cache.mjs'

/** Supplies a small complete result with numeric distinctions ordinary JSON would lose. */
function result() {
    return {
        success: true,
        root: { name: 'part', meshes: [0], children: [] },
        meshes: [
            {
                name: 'body',
                color: [0.1, 0.2, 0.3],
                attributes: {
                    position: { array: [-0, 1, 2, 3, 4, 5, 6, 7, 8] },
                    normal: { array: [0, 0, 1, 0, 0, 1, 0, 0, 1] }
                },
                index: { array: [0, 1, 2] },
                brep_faces: [{ first: 0, last: 0, color: null }]
            }
        ]
    }
}

/** Models the independent ownership of real IndexedDB clones without an extra test dependency. */
class MemoryCache {
    entries = new Map()
    /** Returns a fresh stored value. */
    async get(key) {
        return this.entries.has(key) ? structuredClone(this.entries.get(key)) : null
    }
    /** Commits a private snapshot. */
    async put(key, value) {
        this.entries.set(key, structuredClone(value))
        return true
    }
}

test('geometry transfer preserves every value and metadata without detaching caller buffers', () => {
    const original = result()
    const payload = prepareImportResultTransfer(original)
    assert.equal(payload.transfer.length, 3)
    const received = structuredClone(payload.result, { transfer: payload.transfer })
    assert.ok(payload.transfer.every((buffer) => buffer.byteLength === 0))
    assert.deepEqual(restoreImportResultArrays(received), original)
    assert.ok(received.meshes[0].attributes.position.array instanceof Float64Array)
    assert.ok(received.meshes[0].index.array instanceof Uint32Array)
    const second = prepareImportResultTransfer(received)
    structuredClone(second.result, { transfer: second.transfer })
    assert.equal(received.meshes[0].attributes.position.array.byteLength, 72)
    assert.equal(Object.is(received.meshes[0].attributes.position.array[0], -0), true)
})

test('surface normals have their own cache identity and survive worker transfer alongside the original normals', async () => {
    const read = createCachedFileReader((_format, _source, _params, runtime) => {
        const data = result()
        if (runtime?.includeSurfaceNormals) data.meshes[0].attributes.surfaceNormal = { array: [-0, 1, 0, 0, 1, 0, 0, 1, 0] }
        return data
    }, { revision: 'build', cache: new MemoryCache() })
    assert.equal((await read('step', 'surface')).cacheStatus, 'miss')
    const options = { includeSurfaceNormals: true }
    const fresh = await read('step', 'surface', null, options)
    assert.equal(fresh.cacheStatus, 'miss')
    const packed = prepareImportResultTransfer(fresh.result)
    const received = structuredClone(packed.result, { transfer: packed.transfer })
    assert.ok(received.meshes[0].attributes.surfaceNormal.array instanceof Float64Array)
    assert.deepEqual(restoreImportResultArrays(received), fresh.result)
    const hit = await read('step', 'surface', null, options)
    assert.equal(hit.cacheStatus, 'hit')
    assert.deepEqual(hit.result, fresh.result)
    const original = await read('step', 'surface', null, { includeSurfaceNormals: false })
    assert.equal(original.cacheStatus, 'hit')
    assert.deepEqual(original.result.meshes[0].attributes, result().meshes[0].attributes)
})

test('noninteger, overflowing and negative-zero indices retain their ordinary values', () => {
    for (const values of [
        [-0, 1, 2],
        [-1, 1, 2],
        [0.5, 1, 2],
        [0x100000000, 1, 2]
    ]) {
        const source = result()
        source.meshes[0].index.array = values
        const payload = prepareImportResultTransfer(source)
        assert.deepEqual(payload.result.meshes[0].index.array, values)
        assert.equal(payload.transfer.length, 2)
    }
})

test('worker index packing preserves the full unsigned range and owns a separate buffer for each primitive', () => {
    for (const indices of [
        [0, 0x7fffffff, 0xffffffff],
        new Uint8ClampedArray([0, 255]),
        new Uint16Array([0, 65535]),
        runInNewContext('new Uint32Array([0, 4294967295])'),
        new Float64Array([0, 0xffffffff])
    ]) {
        const geometry = { attributes: {}, index: { array: indices } }
        const { result: packed, transfer } = prepareImportResultTransfer({ meshes: [geometry], lines: [geometry] })
        const received = structuredClone(packed, { transfer })
        assert.equal(transfer.length, 2)
        assert.ok(received.meshes[0].index.array instanceof Uint32Array)
        assert.deepEqual(Array.from(received.meshes[0].index.array), Array.from(indices))
        received.meshes[0].index.array[0] = 3
        assert.equal(received.lines[0].index.array[0], 0)
        assert.equal(indices[0], 0)
    }
})

test('worker clone retains unsupported index representations and sparse entries', () => {
    for (const indices of [
        [0, , 2],
        new Float64Array([0, -0]),
        new Int32Array([-1]),
        Object.setPrototypeOf(new Int32Array([-1, 3]), Uint32Array.prototype),
        new Float64Array([Infinity]),
        new DataView(new ArrayBuffer(4)),
        runInNewContext('new BigInt64Array([1n])'),
        new BigUint64Array()
    ]) {
        const { result: packed, transfer } = prepareImportResultTransfer({ meshes: [{ attributes: {}, index: { array: indices } }] })
        assert.deepEqual(transfer, [])
        assert.equal(packed.meshes[0].index.array, indices)
    }
})

test('authored curves survive worker transfer and persistent cache hits independently of mesh-only reads', async () => {
    const line = {
        name: 'profile',
        attributes: { position: { array: [-0, 0, 0, 2, 1, 0, 3, 4, 5] } },
        index: { array: [0, 1, 1, 2] }
    }
    const cache = new MemoryCache()
    const read = createCachedFileReader(
        (_format, _source, _params, runtime) => {
            const data = result()
            if (runtime?.includeWires === true) data.lines = [structuredClone(line)]
            return data
        },
        { revision: 'build', cache }
    )
    const meshOnly = await read('step', 'source')
    const withCurves = await read('step', 'source', null, { includeWires: true })
    assert.equal(meshOnly.cacheStatus, 'miss')
    assert.equal(withCurves.cacheStatus, 'miss')
    const payload = prepareImportResultTransfer(withCurves.result)
    const received = structuredClone(payload.result, { transfer: payload.transfer })
    assert.equal(payload.transfer.length, 5)
    assert.ok(received.lines[0].attributes.position.array instanceof Float64Array)
    assert.ok(received.lines[0].index.array instanceof Uint32Array)
    assert.deepEqual(restoreImportResultArrays(received).lines, [line])
    withCurves.result.lines[0].attributes.position.array[0] = 100
    const saved = await read('step', 'source', null, { includeWires: true })
    assert.equal(saved.cacheStatus, 'hit')
    assert.deepEqual(saved.result.lines, [line])
    const disabled = await read('step', 'source', null, { includeWires: false })
    assert.equal(disabled.cacheStatus, 'hit')
    assert.deepEqual(disabled.result, meshOnly.result)
})

test('persistent reader results preserve arrays and independent ownership on cache hits', async () => {
    const cache = new MemoryCache()
    let calls = 0
    const read = createCachedFileReader(
        () => {
            calls++
            return result()
        },
        { revision: 'build-a', cache }
    )
    const first = await read('step', 'source')
    const expected = structuredClone(first.result)
    first.result.meshes[0].attributes.position.array[0] = 99
    const second = await read('STP', 'source')
    assert.equal(calls, 1)
    assert.equal(first.cacheStatus, 'miss')
    assert.equal(second.cacheStatus, 'hit')
    assert.deepEqual(second.result, expected)
    second.result.root.name = 'changed'
    assert.deepEqual((await read('step', 'source')).result, expected)
})

test('IGES aliases share a cache entry while BREP retains a distinct entry', async () => {
    const read = createCachedFileReader(result, { revision: 'exchange-formats', cache: new MemoryCache() })
    assert.equal((await read('igs', 'model')).cacheStatus, 'miss')
    assert.equal((await read('IGES', 'model')).cacheStatus, 'hit')
    assert.equal((await read('brep', 'model')).cacheStatus, 'miss')
    assert.equal((await read('BREP', 'model')).cacheStatus, 'hit')
})

test('an existing saved STEP result from the v1 key space is replaced on the next read', async () => {
    const cache = new MemoryCache()
    const old = result()
    old.root.name = 'old geometry'
    // v1 storage key for revision "example-build", format "step", text "cached part" and default settings.
    await cache.put('375e52f97635ac7391640f143a4150b371c0473e8b8d44a481e6d486d37fa0e4', prepareImportResultTransfer(old).result)
    const read = createCachedFileReader(result, { revision: 'example-build', cache })
    const fresh = await read('step', 'cached part')
    assert.equal(fresh.cacheStatus, 'miss')
    assert.equal(fresh.result.root.name, 'part')
    const saved = await read('step', 'cached part')
    assert.equal(saved.cacheStatus, 'hit')
    assert.deepEqual(saved.result, fresh.result)
})

test('content, exact settings, recovery and build revision invalidate cached geometry', async () => {
    const cache = new MemoryCache()
    let calls = 0
    const reader = () => {
        calls++
        return result()
    }
    const read = createCachedFileReader(reader, { revision: 'build-a', cache })
    for (const [source, params, runtime] of [
        ['a', null, null],
        ['b', null, null],
        ['a', { linearUnit: 'inch' }, null],
        ['a', { tolerance: -0 }, null],
        ['a', { tolerance: 0 }, null],
        ['a', null, { recover: false }]
    ])
        assert.equal((await read('step', source, params, runtime)).cacheStatus, 'miss')
    assert.equal((await read('step', 'a')).cacheStatus, 'hit')
    assert.equal(calls, 6)
    const newer = createCachedFileReader(reader, { revision: 'build-b', cache })
    assert.equal((await newer('step', 'a')).cacheStatus, 'miss')
    assert.equal(calls, 7)
})

test('byte views hash only their actual range, and UTF-16 text cannot alias lossy encodings', async () => {
    const cache = new MemoryCache()
    const read = createCachedFileReader(result, { revision: 'build-a', cache })
    assert.equal((await read('step', new Uint8Array([9, 1, 2, 8]).subarray(1, 3))).cacheStatus, 'miss')
    assert.equal((await read('step', new Uint8Array([1, 2]))).cacheStatus, 'hit')
    for (const value of ['\ud800', '\ufffd']) assert.equal((await read('step', value)).cacheStatus, 'miss')
})

test('mutable inputs are snapshotted before asynchronous hashing and importing', async () => {
    const cache = new MemoryCache()
    const source = new Uint8Array([1, 2])
    const params = { linearUnit: 'inch' }
    const read = createCachedFileReader((_format, bytes, settings) => ({ ...result(), observed: [bytes[0], settings.linearUnit] }), {
        revision: 'build-a',
        cache,
        crypto: {
            subtle: {
                async digest(...args) {
                    await new Promise((resolve) => setTimeout(resolve, 0))
                    return crypto.subtle.digest(...args)
                }
            }
        }
    })
    const pending = read('step', source, params)
    source[0] = 9
    params.linearUnit = 'foot'
    assert.deepEqual((await pending).result.observed, [1, 'inch'])
    const hit = await read('step', new Uint8Array([1, 2]), { linearUnit: 'inch' })
    assert.equal(hit.cacheStatus, 'hit')
    assert.deepEqual(hit.result.observed, [1, 'inch'])
})

test('callbacks do not change keys; bypass/refresh and unsafe options do not reuse stale results', async () => {
    const cache = new MemoryCache()
    let calls = 0
    const read = createCachedFileReader(
        () => {
            calls++
            return result()
        },
        { revision: 'build-a', cache }
    )
    await read('step', 'a')
    const events = []
    assert.equal((await read('step', 'a', null, { onProgress: (event) => events.push(event) })).cacheStatus, 'hit')
    assert.equal(events[0].stage, 'cache')
    assert.equal((await read('step', 'a', null, { cache: false })).cacheStatus, 'bypass')
    assert.equal((await read('step', 'a', null, { cache: 'refresh' })).cacheStatus, 'miss')
    assert.equal((await read('step', 'a', null, { parallelMesh: true })).cacheStatus, 'bypass')
    assert.equal(calls, 4)
})

test('failed reads, storage errors and unsafe settings cannot poison the cache or break imports', async () => {
    const cache = new MemoryCache()
    const failed = createCachedFileReader(() => ({ success: false }), { revision: 'a', cache })
    await failed('step', 'a')
    await failed('step', 'a')
    assert.equal(cache.entries.size, 0)
    const denied = createCachedFileReader(result, {
        revision: 'a',
        cache: {
            get() {
                throw Error('denied')
            },
            put() {
                throw Error('quota')
            }
        }
    })
    assert.deepEqual((await denied('step', 'a')).result, result())
    let reads = 0
    const params = {
        get linearUnit() {
            reads++
            return 'inch'
        }
    }
    const read = createCachedFileReader(() => result(), { revision: 'a', cache })
    assert.equal((await read('step', 'a', params)).cacheStatus, 'bypass')
    assert.equal(reads, 0)
    assert.throws(() => createCachedFileReader(result, {}), /revision/)
})

test('Trislate opens its own IndexedDB database and respects explicit application names', async () => {
    const names = []
    const indexedDB = {
        /**
         * Capture the chosen name without opening a real browser database.
         * @param {string} name Database requested by the reader.
         * @returns {never} Simulates a browser denying storage access.
         * @throws {Error} Always reports denied storage.
         */
        open(name) {
            names.push(name)
            throw new Error('Storage unavailable')
        }
    }
    await new IndexedDbImportCache({ indexedDB }).get('key')
    await new IndexedDbImportCache({ indexedDB, name: 'custom' }).get('key')
    assert.deepEqual(names, ['trislate-results-v1', 'custom'])
})

test('blocked or unavailable IndexedDB degrades to misses without a pending open', async () => {
    const unavailable = new IndexedDbImportCache({ indexedDB: {} })
    assert.equal(await unavailable.get('key'), null)
    assert.equal(await unavailable.put('key', result(), 1), false)
    const blocked = new IndexedDbImportCache({
        indexedDB: {
            open() {
                const request = {}
                queueMicrotask(() => request.onblocked())
                return request
            }
        }
    })
    assert.equal(await blocked.get('key'), null)
    assert.equal(await blocked.put('key', result(), 1), false)
    assert.throws(() => new IndexedDbImportCache({ maxBytes: -1 }), /byte limit/)
})

test('an IndexedDB schema failure is a cache miss rather than an uncaught worker error', async () => {
    let aborted = false
    const cache = new IndexedDbImportCache({
        indexedDB: {
            open() {
                const request = {
                    result: {
                        objectStoreNames: {
                            contains() {
                                return false
                            }
                        },
                        createObjectStore() {
                            throw Error('quota')
                        }
                    },
                    transaction: {
                        abort() {
                            aborted = true
                        }
                    }
                }
                queueMicrotask(() => request.onupgradeneeded())
                return request
            }
        }
    })
    assert.equal(await cache.get('key'), null)
    assert.equal(aborted, true)
    await cache.close()
})


test('every combination of geometry reader options has an independent cached result', async () => {
    const flags = ['includeWires', 'includeSurfaceNormals', 'includeOpenShellFlags']
    const storage = new MemoryCache()
    const read = createCachedFileReader((_format, _bytes, _params, options) => {
        const output = result()
        output.root.name = flags.filter((flag) => options[flag] === true).join(',')
        if (options.includeOpenShellFlags === true) output.meshes[0].openShell = true
        return output
    }, { revision: 'geometry-options', cache: storage })
    const combinations = flags.reduce(
        (sets, flag) => sets.flatMap((set) => [set, { ...set, [flag]: true }]),
        [{}]
    )
    for (const options of combinations) {
        const first = await read('step', 'geometry', null, options)
        assert.equal(first.cacheStatus, 'miss')
    }
    for (const options of combinations.reverse()) {
        const hit = await read('step', 'geometry', null, Object.fromEntries(flags.map((flag) => [flag, options[flag] === true])))
        assert.equal(hit.cacheStatus, 'hit')
        assert.equal(hit.result.root.name, flags.filter((flag) => options[flag] === true).join(','))
        assert.equal(hit.result.meshes[0].openShell, options.includeOpenShellFlags)
    }
})
