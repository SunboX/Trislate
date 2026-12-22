/**
 * @typedef {{array: ArrayLike<unknown> | ArrayBufferView}} TransferAttribute
 * Geometry buffer and its accompanying reader metadata.
 */

/**
 * @typedef {object} TransferGeometry
 * @property {Record<string, TransferAttribute>} attributes Position, normals or other reader attributes.
 * @property {TransferAttribute} [index] Triangle or segment indices, when the primitive is indexed.
 */

/**
 * @typedef {object} CachedRead
 * @property {object} result Reader output with ordinary JavaScript geometry arrays.
 * @property {'hit'|'miss'|'not-stored'|'bypass'} cacheStatus Whether the read reused storage, wrote a result, failed to write, or skipped storage.
 * @property {{totalMs: number, importMs: number}} timings Elapsed time on this call and time spent in the reader. Cache hits have zero import time.
 */

export {}
