import { createExactDataKey } from '../runtime/exact-data-key.mjs'
import { IndexedDbImportCache } from './indexed-db-import-cache.mjs'
import { prepareImportResultTransfer, restoreImportResultArrays } from './import-result-transfer.mjs'

/** @import { CachedRead } from './types.mjs' */

const formatAliases = new Map([
    ['stp', 'step'],
    ['igs', 'iges'],
    ['vrml', 'wrl']
])

/**
 * Wraps a reader with opt-in, content-addressed local result caching.
 * Change the revision whenever the importer or any component that affects its output changes.
 * Ordinary reader results retain their Array shape and independent ownership.
 * @param {function(string, unknown, object|null, object|null): Promise<object>|object} reader Format reader.
 * @param {{revision: string, cache?: object, crypto?: Crypto}} options Build identity and optional storage/runtime.
 * @returns {(format: string, source: unknown, params?: object|null, runtime?: object|null) => Promise<CachedRead>} Cached reader.
 * @throws {TypeError} If the reader is missing or the revision is empty.
 */
export function createCachedFileReader(reader, options) {
    if (typeof reader !== 'function' || typeof options?.revision !== 'string' || !options.revision) {
        throw new TypeError('A reader and complete importer revision are required')
    }
    const cache = options.cache ?? new IndexedDbImportCache()
    const crypto = options.crypto ?? globalThis.crypto
    return async (format, source, params = null, runtime = null) => {
        const started = performance.now()
        const lowerFormat = String(format).toLowerCase()
        const normalizedFormat = formatAliases.get(lowerFormat) ?? lowerFormat
        let key = null
        let readSource = source
        let readParams = params
        let readRuntime = runtime
        if (runtime?.cache !== false && cache.available !== false && crypto?.subtle) {
            try {
                // Hash and import the same owned snapshot even if a caller changes
                // its byte view or settings while WebCrypto/IndexedDB is pending.
                const originalSettings = createExactDataKey(params)
                const snapshot = originalSettings === null ? null : structuredClone(params)
                if (originalSettings !== null && createExactDataKey(snapshot) === originalSettings) {
                    const sourceCopy =
                        typeof source === 'string'
                            ? source
                            : source instanceof ArrayBuffer
                              ? source.slice(0)
                              : ArrayBuffer.isView(source)
                                ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength).slice()
                                : source
                    const runtimeCopy = runtime == null ? null : Object.defineProperties({}, Object.getOwnPropertyDescriptors(runtime))
                    key = await createKey(normalizedFormat, sourceCopy, snapshot, runtimeCopy, options.revision, crypto)
                    if (key) {
                        readSource = sourceCopy
                        readParams = snapshot
                        readRuntime = runtimeCopy
                    }
                }
            } catch {
                /* Import without storage. */
            }
        }
        if (key && runtime?.cache !== 'refresh') {
            try {
                const stored = await cache.get(key)
                if (stored?.success === true && Array.isArray(stored.meshes)) {
                    const result = restoreImportResultArrays(stored)
                    runtime?.onProgress?.({ stage: 'cache', state: 'finish', progress: 1, message: 'Loaded model from local cache' })
                    return { result, cacheStatus: 'hit', timings: { totalMs: performance.now() - started, importMs: 0 } }
                }
            } catch {
                /* Corrupt or denied storage cannot prevent a fresh import. */
            }
        }
        const importStarted = performance.now()
        const result = await reader(format, readSource, readParams, readRuntime)
        const importMs = performance.now() - importStarted
        let written = false
        if (key && result?.success === true) {
            try {
                const packed = prepareImportResultTransfer(result).result
                written = await cache.put(key, packed, estimateStoredBytes(packed))
            } catch {
                /* Oversized, unsupported and quota-limited results remain usable. */
            }
        }
        return {
            result,
            cacheStatus: written ? 'miss' : key ? 'not-stored' : 'bypass',
            timings: { totalMs: performance.now() - started, importMs }
        }
    }
}

/**
 * Derives a versioned cache key for an import whose settings have stable cache semantics.
 *
 * @param {string} format Canonical format identifier used to identify the reader.
 * @param {string|ArrayBuffer|ArrayBufferView} source Owned snapshot of the input text or byte range.
 * @param {object|null} params Snapshot of geometry-affecting importer settings.
 * @param {object|null} runtime Runtime flags inspected through their property descriptors.
 * @param {string} revision Fingerprint of the reader and every binary or module it depends on.
 * @param {Crypto} crypto Browser cryptography implementation with SHA-256 support.
 * @returns {Promise<string|null>} Hexadecimal cache key, or null when the input cannot be keyed safely.
 */
async function createKey(format, source, params, runtime, revision, crypto) {
    const descriptors = runtime == null ? {} : Object.getOwnPropertyDescriptors(runtime)
    // Callbacks affect reporting only. Foreign worker/reader controls are kept
    // outside caching until their output contract has an explicit cache witness.
    const supported = ['cache', 'recover', 'onProgress', 'includeWires', 'includeSurfaceNormals', 'includeOpenShellFlags']
    if (Reflect.ownKeys(descriptors).some((key) => !supported.includes(key))) {
        return null
    }
    if (Object.values(descriptors).some((descriptor) => !('value' in descriptor))) {
        return null
    }
    const geometryOptions = [revision, format, params, runtime?.recover !== false]
    if (runtime?.includeWires === true) {
        geometryOptions.push('includeWires')
    }
    if (runtime?.includeSurfaceNormals === true) {
        geometryOptions.push('includeSurfaceNormals')
    }
    if (runtime?.includeOpenShellFlags === true) {
        geometryOptions.push('includeOpenShellFlags')
    }
    const settings = createExactDataKey(geometryOptions)
    if (settings === null) {
        return null
    }
    let bytes
    let kind
    if (typeof source === 'string') {
        // JSON escaping retains lone UTF-16 surrogates that TextEncoder alone replaces.
        bytes = new TextEncoder().encode(JSON.stringify(source))
        kind = 'text'
    } else if (source instanceof ArrayBuffer) {
        bytes = new Uint8Array(source)
        kind = 'bytes'
    } else if (ArrayBuffer.isView(source)) {
        bytes = new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
        kind = 'bytes'
    } else {
        return null
    }
    const sourceDigest = await crypto.subtle.digest('SHA-256', bytes)
    // The witness keeps string and byte inputs distinct, even when the reader
    // ultimately decodes them to the same text.
    const witness = new TextEncoder().encode('trislate-result-cache-v2|' + kind + '|' + hex(sourceDigest) + '|' + JSON.stringify(settings))
    return hex(await crypto.subtle.digest('SHA-256', witness))
}

/**
 * Encodes raw digest bytes in their original order.
 *
 * @param {ArrayBuffer} buffer Digest bytes returned by WebCrypto.
 * @returns {string} Two lowercase hexadecimal characters per byte.
 */
function hex(buffer) {
    return Array.from(new Uint8Array(buffer), (value) => value.toString(16).padStart(2, '0')).join('')
}

/**
 * Estimates the structured-clone storage cost of a packed result.
 *
 * @param {object} result Import result with geometry packed into typed arrays.
 * @returns {number} Estimated bytes including metadata, container overhead, and unique backing buffers.
 */
function estimateStoredBytes(result) {
    const pending = [result]
    // IndexedDB stores shared backing buffers once. Charging each view for the
    // entire buffer would overcount meshes that share one transferred allocation.
    const seen = new Set()
    let bytes = 0
    while (pending.length) {
        const value = pending.pop()
        if (typeof value === 'string') {
            bytes += 32 + value.length * 2
        } else if (!value || typeof value !== 'object') {
            bytes += 16
        } else if (!seen.has(value)) {
            seen.add(value)
            bytes += 128
            if (ArrayBuffer.isView(value)) {
                if (!seen.has(value.buffer)) {
                    seen.add(value.buffer)
                    bytes += value.buffer.byteLength
                }
            } else {
                for (const [key, entry] of Object.entries(value)) {
                    bytes += 32 + key.length * 2
                    pending.push(entry)
                }
            }
        }
    }
    return bytes
}
