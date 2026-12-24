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

/**
 * Request for the import worker. Every field has to survive structured cloning, so `options` cannot contain callbacks. The field
 * `reportProgress` takes the place of `onProgress`.
 * @typedef {object} ImportWorkerRequest
 * @property {number|string} [id] Returned with the answer. It assigns the results when a page sends several files.
 * @property {string} format Format name for `ReadFile`. The worker loads the reader of this format when it is needed.
 * @property {string|ArrayBuffer|ArrayBufferView} buffer Source text or bytes.
 * @property {object|null} [params] Import parameters.
 * @property {import('../api/types.mjs').StepReadOptions|null} [options] Runtime options.
 * @property {boolean} [reportProgress] Sends {@link ImportWorkerProgress} messages while a STEP file is read. Defaults to false.
 */

/**
 * Progress of the request that the worker is reading. It has no `result`, which distinguishes it from the answer that follows.
 * The worker sends a message at most every 50 ms, so that a small file can be ready without one.
 * @typedef {object} ImportWorkerProgress
 * @property {number|string} [id] Identifier of the request.
 * @property {import('../api/types.mjs').ImportProgress['stage']} stage Current stage of the import.
 * @property {number} progress Share of the import that is done, from 0 to 1.
 */

/**
 * Answer of the import worker. Positions and normals are Float64 arrays and indices are Uint32 arrays.
 * When the modules of a reader cannot be loaded, the worker raises its `error` event instead and drops all waiting requests.
 * @typedef {object} ImportWorkerResponse
 * @property {number|string} [id] Identifier of the request.
 * @property {import('../api/types.mjs').ImportResult} result Import result, or `success: false` after an error.
 */

export {}
