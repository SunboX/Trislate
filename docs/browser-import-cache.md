# Browser import caching and geometry transfer

The public readers `ReadFile`, `ReadStepFile` and `ReadVrmlFile` operate independently of
storage. To reuse saved models across browser sessions, wrap `ReadFile` with
`createCachedFileReader`. By default the wrapper checks IndexedDB before calling the reader.

## Reusable APIs

```js
import { ReadFile, createCachedFileReader, IndexedDbImportCache } from 'trislate'

const cache = new IndexedDbImportCache()
const readCached = createCachedFileReader(ReadFile, {
    cache,
    revision: 'complete-importer-build-fingerprint'
})
const { result, cacheStatus, timings } = await readCached('step', bytes, params)
```

Choose a revision that identifies every module and binary the reader uses. For example,
use a build fingerprint covering the importer, its worker protocol and package metadata.
Update it whenever a change can affect the result. Readers that produce different outputs
need distinct revisions even when they share the same database.

To bypass storage for one read or refresh the entry, pass a fourth argument to the wrapper.

```js
await readCached('step', bytes, params, { cache: false })
await readCached('step', bytes, params, { cache: 'refresh' })
```

`false` skips both reads and writes. `'refresh'` skips the lookup and attempts to save
a fresh successful import. Check `cacheStatus` when measuring import time, since a hit
skips parsing and meshing.

Keys also include SHA-256 of the actual input range, format, exact import parameters and recovery policy. Source bytes and settings are snapshotted before asynchronous cache work. Unknown runtime controls, unsafe settings, missing WebCrypto or storage failures bypass caching. Callbacks do not affect the cache key. Cache hits report a completed `cache` progress event. Reader implementations must depend only on the supplied data/settings and the implementation identified by their revision.

Format names are case-insensitive. The pairs `iges` and `igs`, `step` and `stp`, and `vrml` and `wrl` each share a cache entry. BREP uses its own key.

STEP requests with `includeWires: true` use a separate cache key. The worker transfers the positions and endpoint pairs of each authored curve alongside the mesh buffers. A cache hit restores the same line geometry as a fresh import.

Every STEP read resolves oriented face occurrences and converts extrusion trims
to their physical dimensions. The cache key includes the prefix `trislate-result-cache-v2|`.
A changed prefix forces a fresh import on the next read. This prevents reuse
of entries that omitted faces or used incorrect trim units. Cached lines retain
their `auxiliary` flag so cached and freshly imported solids use the same camera bounds.

`includeSurfaceNormals: true` also selects a separate STEP cache entry. Its optional `surfaceNormal` attribute travels as an independent Float64 buffer and returns as an ordinary Array on a cache hit. `includeOpenShellFlags: true` also has a distinct cache key so callers requesting shell metadata always receive the corresponding result.

The wrapper returns `{ result, cacheStatus, timings }`. Each caller owns independent geometry arrays.
Failed reads are never saved.

| `cacheStatus` | What happened |
| --- | --- |
| `hit` | The wrapper restored a saved result. `timings.importMs` is zero. |
| `miss` | The reader ran and the wrapper stored its result. |
| `not-stored` | The wrapper computed a key but could not save the result. |
| `bypass` | The reader ran without a cache key. |

## Binary worker output

```js
import { prepareImportResultTransfer } from 'trislate'

const payload = prepareImportResultTransfer(result)
self.postMessage({ result: payload.result }, payload.transfer)
```

This helper copies geometry into independently owned Float64 position/normal arrays and Uint32 indices when integer values fit exactly. Unsupported index sequences retain their original representation. Positions and normals retain full precision until the viewer converts them to Float32 for the GPU. Hierarchy, names, colors, face records, diagnostics and other metadata remain in the result. Only the new buffers enter the transfer list, so original reader results, borrowed views and cache snapshots are not detached. Use `restoreImportResultArrays` to return to ordinary arrays after transfer.

The ready-made [import worker](importing.md#read-files-in-a-worker) answers with this payload. It reads every file without a cache.

A worker of your own can defer reader initialization until the wrapper invokes its reader callback. On a hit, the wrapper restores the geometry and skips that callback. The worker can then transfer the restored result using the same helper it uses for a fresh import.

## Storage policy

`IndexedDbImportCache` uses an origin-local IndexedDB database named `trislate-results-v1`, with a default estimated 256 MiB budget. Binary buffer lengths, metadata and conservative container overhead count toward this budget. The cache evicts old entries atomically and skips oversized results. Recency metadata is separate from result data so cache hits do not rewrite complete geometry. Blocked opens, denied storage and quota failures cannot turn a valid import into a failure.

Trislate 0.0.93 changes the default database name and cache key prefix. The first read after upgrading imports each model again. Entries in a previous database remain in browser storage until cleared or evicted.

Stored data includes imported geometry and metadata such as model names. Original CAD file bytes are not stored. No remote cache, telemetry or upload is added. Browser storage policies may evict entries. Use `await cache.clear()` to remove entries. Use `await cache.close()` to release an explicitly owned connection. Applications may configure `name`, `maxBytes` and an IndexedDB factory when constructing a cache.

## Local validation, 29 October 2026

The measurements below used the retired PCB package and AP203 part. Use the [current benchmark procedure](browser-benchmarking.md) for generated scenes.

The consolidated `npm test` run completed with 4,295 passing tests, zero failures, 11 skips and five TODOs. Browser checks covered fresh worker requests for both engines, cache misses and hits, changed units, clearing saved models, storage eviction, oversized entries, and STEP and VRML imports. The LQFP64 comparison found zero face-level mismatches.

Local Chrome 156 measurements below use three alternating fresh/cache-hit samples per engine, each with a new worker and browser HTTP resources already warm. Timings run from worker construction through receipt of its result, including model fetching, engine loading when needed, cache work and geometry transfer. They exclude viewer construction and drawing. These measurements describe the October build. A cache hit skips parsing and cannot measure parser throughput.

| Model | Engine | Fresh import median | Opt-in saved result median |
| --- | --- | ---: | ---: |
| LQFP64.step | SRC | 4,663 ms | 34.9 ms |
| LQFP64.step | WASM | 1,724 ms | 30.9 ms |
| rear.stp | SRC | 7,989 ms | 57.6 ms |
| rear.stp | WASM | 2,607 ms | 40.2 ms |

For each engine/model/settings combination, full result hashes matched between fresh imports, forced refreshes and cache hits after normalizing binary geometry to ordinary Arrays. This verifies cache consistency for the measured inputs within each engine. For comparisons between engines, use the [gallery audit](reference-parity-audit.md).

A separate browser MessageChannel experiment compared ordinary result cloning against binary packing/transfer, including conversion into the same GPU input buffers. Ten alternating samples after warmup gave 6.0 → 1.55 ms for LQFP64 and 17.65 → 3.90 ms for rear. GPU buffer hashes were identical. These savings apply to the handoff/preparation stage, not the whole import. Fresh SRC imports remain substantially slower than WASM on these STEP inputs.
