# AP203 B-Spline Performance and Gallery Timing Design

## Status

Approved in conversation on 2026-07-15; written specification pending user review.

## Context

Several AP203 compare cards show multi-minute `src` times beside much smaller WASM times. The current card timer starts before an import
job enters its bounded worker pool and stops after rendering, so `Total render time` includes queue wait, importer execution, result handling,
and rendering. Because the `src` and WASM pools are independent, their queue delays are not comparable model-by-model.

Fresh single-model measurements separate queue delay from real work:

| Model              | Isolated Node `src` | Single-page `src` | Single-page WASM | Diagnosis                                      |
| ------------------ | ----------------------: | --------------------: | ---------------: | ---------------------------------------------- |
| `moon_buggy.stp`   |              `94.934 s` |              `78.0 s` |         `534 ms` | Heavy B-spline work plus gallery queue delay   |
| `piston.stp`       |              `14.522 s` |             `10.25 s` |         `375 ms` | Heavy B-spline work plus gallery queue delay   |
| `mycami2.stp`      |                `144 ms` |              `268 ms` |         `235 ms` | Queue delay only                               |
| `nasty_cheese.stp` |                `628 ms` |              `740 ms` |         `937 ms` | Queue delay only; isolated `src` is faster |

The current full AP203 gallery baseline is three complete runs at `222987 ms`, `222247 ms`, and `221477 ms`, with a `222247 ms` median.
Every run completed 54 models and 108/108 cards with zero page or console errors and canonical structural projection SHA-256
`21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` after excluding volatile timing rows.

## Profile Evidence

The `moon_buggy.stp` profile sampled `94.996 s`:

- `resolveRationalBsplineSurfaceAxisDerivativeBoundAt`: `12.650 s` self-time (`13.32%`);
- `resolveCachedBsplineBasisFunctions`: `11.765 s` (`12.38%`);
- `evaluateBsplineSurfacePoint`: `4.423 s` (`4.66%`);
- `resolveSurfaceBasisCache`: `1.616 s` (`1.70%`).

The independent `piston.stp` profile sampled `15.265 s` and reproduced the same leading B-spline costs:

- `resolveCachedBsplineBasisFunctions`: `4.016 s` (`26.31%`);
- `resolveRationalBsplineSurfaceAxisDerivativeBoundAt`: `2.538 s` (`16.63%`);
- `evaluateBsplineSurfacePoint`: `1.603 s` (`10.50%`);
- `resolveSurfaceBasisCache`: `0.536 s` (`3.51%`).

This agreement supports one generic optimization rather than model-specific rules.

## Goals

1. Reduce actual `src` B-spline import time for both `moon_buggy.stp` and `piston.stp` without changing serialized importer results.
2. Report queue wait separately from active import/render time so fast queued models do not appear computationally slow.
3. Preserve the current bounded worker counts, largest-first seed, stable remainder order, card order, and complete-gallery throughput.
4. Preserve all geometry predicates, numeric tolerances, evaluation order, mesh and triangle order, hierarchy, colors, and units.
5. Keep every production optimization universal and derived only from immutable B-spline surface structure and scheduler state.

## Non-Goals

- Changing tessellation density, deflection, projection tolerances, Delaunay predicates, or parity behavior.
- Tuning behavior for a fixture name, model name, path, coordinate set, or known output array.
- Reordering the stable gallery remainder to make small cards appear earlier at the expense of the complete-gallery makespan.
- Increasing importer or nested mesh worker counts.
- Optimizing WASM internals.
- Treating `nasty_cheese.stp`'s existing geometry mismatches or `piston.stp`'s known-bad WASM reference as part of this performance change.

## Design

### Pass One: Cache B-Spline Axis Derivative Bounds

`resolveBsplineSurfaceAxisResolution(surface, axis, tolerance3d)` currently rescans the complete control net on every request. The
expensive derivative bound depends on the immutable surface and axis, while only the final division depends on `tolerance3d`.

Add a module-local `WeakMap` keyed by the surface descriptor. Each value stores the final U and V derivative-bound denominators used by the
current resolution calculation. The first request for an axis performs the existing arithmetic in the existing order and caches the final
bound. Later requests return `tolerance3d / cachedBound` without touching poles or weights again.

Invalid or unsupported surfaces retain the existing `0` result. A cached zero must be distinguishable from an axis that has not yet been
computed. The cache remains external to surface objects so frozen descriptors and public result shapes are unchanged.

### Pass Two: Replace Composite Basis Keys With Numeric Nested Maps

The current point and derivative basis caches allocate strings such as `` `${span}|${degree}|${parameter}` `` for every lookup. Profiles
show that key construction and string-backed map lookup cost more than calculating the basis values themselves.

Replace each per-surface, per-axis cache with a structured cache that uses numeric map keys for span, degree, derivative order, and parameter.
The cache must preserve the existing exact-number identity semantics, cached array reuse, and `4096`-entry clear policy. Clearing resets all
nested maps and the total entry count together.

No parameter rounding, tolerance bucketing, approximate lookup, or cross-surface sharing is allowed. Basis evaluation arithmetic and returned
arrays remain unchanged.

### Gallery Timing Semantics

Extend the internal worker-pool job callbacks with an optional `onStarted` callback. Invoke it exactly once immediately before the worker
receives the job. Existing callers that omit the callback remain unchanged.

For each comparison card, record:

- enqueue time immediately before `importModel`;
- active start time from `onStarted`;
- completion time after result summarization and viewer creation.

Render three explicit metadata rows:

- `Queue wait`: enqueue to worker start;
- `Import + render`: worker start to completed card;
- `Total elapsed`: enqueue to completed card.

Remove the misleading `Total render time` label. Timing fields remain presentation-only and must not be added to importer result objects or
their exact-output digests. Worker failures retain the existing card-local error behavior.

### Scheduling

Do not change scheduling in this work. The compare page retains two bounded `src` importer workers where hardware permits, one WASM
worker, at most two nested mesh workers per active `src` import, the largest-single-input seed, and stable manifest order for all
remaining jobs.

This keeps the already-measured `222247 ms` gallery median as the throughput baseline. The new timing rows explain independent pool queueing
without trading away complete-gallery performance.

## Testing Strategy

### Test-Driven Cache Coverage

1. Add a focused axis-bound regression that wraps a synthetic rational control net with access-counting proxies. The first resolution call
   must read the control net; a second call for the same surface and axis at a different tolerance must return the exact expected value with
   no additional pole or weight reads.
2. Add exact output cases for U and V axes, rational and non-rational surfaces, unsupported surfaces, and distinct surface objects.
3. Add focused basis-cache coverage proving repeated point and derivative evaluations reuse exact cached arrays without composite snapshot
   strings, preserve cache clear behavior, and retain existing point/derivative values.
4. Observe each regression fail for the expected pre-optimization reason before changing production code.

### Scheduler and Metadata Coverage

1. Use deferred fake worker jobs to prove `onStarted` fires only when a worker actually accepts a queued job and exactly once per job.
2. Verify a second queued job receives positive queue delay while its active duration excludes that delay.
3. Verify cards render `Queue wait`, `Import + render`, and `Total elapsed` and no longer label queue-inclusive time as `Total render time`.
4. Preserve existing worker-count, failure-isolation, progress, termination, and stable-order tests.

### Exact Importer Locks

Fresh post-change imports must retain these complete-result SHA-256 digests:

- `moon_buggy.stp`: `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba`;
- `piston.stp`: `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`;
- `mycami2.stp`: `d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59`;
- `nasty_cheese.stp`: `7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291`.

## Performance and Browser Acceptance

1. Capture three fresh pre-change and three fresh post-change Node timings for `moon_buggy.stp` and `piston.stp` in isolated processes.
2. Require at least a `20%` median reduction for `moon_buggy.stp` and a `30%` reduction for `piston.stp`. Report actual results even if a
   target is missed.
3. Capture post-pass CPU profiles and require the combined derivative-bound scan and composite basis-key hotspots to fall by at least `80%`.
4. Recheck all four single-model browser routes. `mycami2.stp` and `nasty_cheese.stp` must expose their sub-second active work separately
   from queue wait; `moon_buggy.stp` and `piston.stp` must retain their current card geometry and summaries.
5. Run three fresh complete-gallery browser sessions. Every run must complete 108/108 cards with zero new errors, preserve the 34 match / 15
   mixed / 5 known-reference inventory, and have a median no slower than `222247 ms`.
6. Canonical structural projections must exclude all three volatile timing rows and retain SHA-256
   `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`.
7. Run the focused cache, scheduler, compare-page, and exact-digest tests plus `npm run test:src`. Report the repository's known existing
   failure inventory separately from regressions.

## Documentation and Commit Scope

Document measured before/after timings, profile shares, exact digests, browser timing semantics, and complete-gallery evidence in the
implementation plan. Work directly on `main`; do not create branches or worktrees. Preserve unrelated dirty state if it appears.
