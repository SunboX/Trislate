# AP203 Aggressive Rendering Performance Design

## Status

Approved in conversation on 2026-07-15; written specification pending user review.

## Context

The previous two performance efforts reduced the complete 54-model `steptools-ap203` compare-gallery median from `222.247 s` to
`161.017 s`, a `27.5%` improvement, while preserving the canonical structural projection. The new DevTools trace
`Trace-20260715T085057.json.gz` covers `80.465 s` of the optimized implementation and shows that rendering is no longer the relevant
bottleneck.

The trace contains 22 CPU profiles:

| Worker family    | Profiles | Active CPU time |
| ---------------- | -------: | --------------: |
| `src` mesh   |       18 |     `166.455 s` |
| `src` import |        2 |      `41.720 s` |
| WASM             |        1 |       `4.374 s` |
| Renderer         |        1 |       `0.921 s` |

The remaining `src` cost is concentrated in two generic families:

- mutable triangle-edge indexing, candidate queueing, and constrained-Delaunay legalization account for roughly `60` CPU-seconds;
- B-spline point, derivative, basis-cache, and cached-polynomial evaluation account for roughly `50` CPU-seconds.

The largest individual mesh profile spends `35.657 s` inclusively inside constrained-Delaunay legalization. Across all mesh profiles,
`MutableTriangleEdgeIndex.#attachTriangle` contributes `19.629 s` self-time, `RankedEdgeCandidateQueue.pushUnique` contributes `13.216 s`,
and `MutableTriangleEdgeIndex.replaceTriangles` contributes `37.837 s` inclusively. The implementation repeatedly constructs canonical
edge strings, snapshots incident-entry arrays, detaches and reattaches unchanged triangle slots, performs string-map lookups, and retains
stale heap nodes.

Across import and mesh profiles, direct B-spline point evaluation, numeric cache lookup, Bohm conversion, basis functions, basis derivatives,
and cached derivative state account for the other dominant family. The current numeric parameter cache traverses four nested maps even
though degree and derivative order are fixed for most per-surface callers. The cached derivative evaluator also rebuilds the same
span-local polynomial coefficients for every parameter sampled inside one span.

## Goals

1. Reduce the three-run complete-gallery median from `161.017 s` to at most `128.814 s`, a further `20%` improvement.
2. Target a stretch median of at most `120.763 s`, a further `25%` improvement.
3. Preserve exact importer output, deterministic topology, rendering, scheduling, and test behavior.
4. Remove string allocation, redundant adjacency mutation, stale queue nodes, repeated control-index resolution, and repeated span-polynomial
   construction from the hottest paths.
5. Keep every optimization universal and derived from topology, surface structure, knot spans, and exact numeric parameters.

## Non-Goals

- Changing tessellation density, deflection, projection tolerances, Delaunay predicates, triangle selection, or geometry acceptance rules.
- Increasing browser import-worker or nested mesh-worker counts.
- Reordering gallery jobs or changing queue timing semantics.
- Modifying WASM behavior.
- Special-casing model names, fixture names, file paths, coordinates, labels, or known output.
- Fixing known parity debt unless a generic optimization exposes a real regression in newly changed code.

## Architecture

### Numeric edge identity

`MutableTriangleEdgeIndex` will resolve each canonical ordered vertex pair to a stable numeric `edgeId` for the lifetime of the index. A
nested numeric registry maps `firstIndex -> secondIndex -> edgeId`; it does not build a composite numeric value that could exceed JavaScript's
safe integer range. Dense arrays indexed by `edgeId` hold live records, and a dense triangle-slot array holds the current edge ID for each
`triangleIndex * 3 + edgeIndex` rank.

The live record retains `firstIndex`, `secondIndex`, `rank`, `version`, and a canonical string `key`. The key is constructed once when the
numeric identity is first registered and remains available for constrained-edge sets, diagnostics, and the existing compatibility surface.
Hot-path lookup, queue validation, attachment, and detachment use only `edgeId`.

Incident triangle slots are stored internally as sorted numeric slot ranks. Production callers decode the two incident triangle indexes
directly from those ranks. Compatibility access to `{triangleIndex, edgeIndex}` descriptors uses the existing stable per-slot descriptor
objects, preserving descriptor identity and ordered `entries` behavior without using descriptor searches in the hot path.

Edge IDs are not reused within one index lifetime. The dense registry is bounded by the number of unique diagonals observed during that
legalization operation and replaces the current combination of transient string keys, record recreation, snapshot maps, and stale heap
nodes.

### Batch triangle replacement

`replaceTriangles` will resolve the old and new edge IDs for all supplied triangle slots before mutating adjacency. It will then:

1. mark every old and new edge ID as affected, including an unchanged edge whose opposite vertex may have changed;
2. skip detach/attach work for slots whose edge ID is unchanged;
3. remove changed slot ranks from old records and insert them into new records;
4. finalize each affected record once, restoring sorted incident ranks and the earliest-slot rank;
5. increment a record version only when its ordered incident-slot membership changed;
6. remove empty records from the live-record array; and
7. return a structured change set containing live affected records and retired edge IDs from a new production-oriented replacement method.

The batch keeps scalar pre-mutation metadata on touched records rather than allocating a `previousRecords` map and copying complete incident
entry arrays. The triangle array receives cloned replacement triplets exactly as it does today.

The existing `replaceTriangles(replacements) -> Set<string>` method remains as a compatibility wrapper around the same batch core. Existing
callers and tests therefore retain their observable API, while production legalization and constraint replay use the structured numeric
change set without constructing an affected-key set or looking every key up again.

### Indexed candidate queue

Production legalization and constraint replay will use an indexed binary min-heap with at most one current node per `edgeId`. A dense
edge-ID-to-heap-position table supports allocation-free `upsert`, removal, and validation. Updating an existing candidate changes its
rank/version snapshot in place and restores heap order in the necessary direction.

The comparator remains deterministic: record rank first and canonical string key as the defensive tie-breaker. Live edge ranks are unique
because one triangle slot can be the earliest slot of only one live edge, but retaining the existing tie-breaker protects malformed and test
inputs.

Retired edge IDs are removed immediately. A shifted node is validated against the current dense live-record entry and version. Eliminating
stale snapshots may reduce internal pop operations but must not change which live record is returned next.

The existing exported `RankedEdgeCandidateQueue` API, including `push`, `pushUnique`, `shift`, and `size`, remains observable-compatible for
existing callers and tests. A separate `IndexedEdgeCandidateQueue` becomes the production implementation for legalization and constraint
replay. This keeps duplicate-snapshot compatibility behavior out of the optimized one-node-per-edge structure.

### Meshing-scoped B-spline evaluation context

One B-spline evaluation context will be created for each surface-sampling operation and passed through the internal evaluation options. Public
standalone evaluation calls that do not receive a context retain the current generic behavior. This prevents long-lived copied control data
and preserves the current response to callers mutating a surface between independent evaluations.

For each surface used by the context, a compiled descriptor stores:

- fixed U/V degrees, last evaluable spans, periodic flags, domains, and control-grid dimensions;
- lazily constructed active U and V control-index arrays per span, including periodic wrapping;
- specialized exact-parameter basis caches whose outer structure already represents the fixed axis degree and derivative order; and
- a bounded span-pair cache for local polynomial coefficients and immutable span scaling metadata.

The compiled descriptor stores indexes and metadata, not copied control-point coordinates. Tight rational and non-rational point kernels
load the current points and weights from the source surface, use precomputed active indexes, and preserve the current U-outer/V-inner
multiplication and accumulation order. No generated code or runtime `eval` is used.

### Specialized basis caches

The current general `degree -> derivative order -> span -> parameter` hierarchy remains available to generic callers. Contextual point
evaluation instead selects a cache fixed to one surface axis, degree, and derivative order before entering the hot path. Its lookup is
`span -> exact parameter -> cached array`.

The caches preserve JavaScript `Map` numeric identity, including the current `-0`/`0` behavior, return the exact cached array object, and keep
the existing clear-before-insert bound. No rounding, quantization, tolerance bucket, or approximate parameter reuse is allowed.

### Span-local polynomial coefficient cache

`evaluateBsplineSurfaceCachedDerivativeState` currently gathers active poles, applies Bohm conversion, and builds local polynomial
coefficients every time it evaluates a parameter. Within one immutable meshing operation, those coefficients depend on the surface and
`uSpan`/`vSpan`, not on the exact U/V parameter inside those spans.

The contextual evaluator will lazily create one coefficient entry per active span pair. Each entry stores the coefficient array, dimension,
degrees, span centers, half-span lengths, and inverse scales. Point and derivative evaluation then performs only the existing local-polynomial
evaluation and derivative scaling.

The coefficient cache is bounded per surface. Reaching the bound clears the surface's coefficient entries before inserting the next entry;
recomputation is exact and affects performance only. Rational derivative requests, invalid spans, empty control grids, non-finite or degenerate
span lengths, and unsupported structures retain the current `null` fallback behavior.

## Data Flow

### Legalization

1. Construct the numeric edge registry and dense adjacency once from the copied triangle array.
2. Seed the indexed heap with every ranked live record.
3. Shift the lowest-ranked current record and run the existing constrained-edge and Delaunay predicates unchanged.
4. On a flip, submit the same two replacement triangles to the batch replacement API.
5. Remove retired IDs from the heap and upsert every live affected record.
6. Continue until no candidate remains or the existing iteration bound is reached.

Constraint replay follows the same indexed queue but retains its existing segment-intersection filtering and locked-adjacent-edge checks.

### Surface evaluation

1. The surface sampler creates or resolves its operation-scoped evaluation context.
2. UV normalization and clamping run through the current functions.
3. Span lookup resolves contextual active control indexes and the specialized exact basis cache.
4. Direct point evaluation uses the matching rational or non-rational tight kernel.
5. Cached derivative evaluation resolves or constructs the exact span-pair polynomial entry and evaluates it with the current arithmetic.
6. Unsupported cases use the current generic evaluator rather than approximating a result.

## Behavioral Invariants

- Canonical edge keys, ordered live records, incident entry ordering, stable slot-descriptor identity, record ranks, and versions remain
  observable-equivalent to the current implementation.
- Every edge whose legality or crossing status can change is reconsidered, even when its endpoints and incident slots are unchanged.
- The next live candidate returned by either production queue is identical to the current rebuild/lazy-invalidation behavior.
- Triangle arrays, triangle-order arrays, mesh order, hierarchy, colors, units, and serialized importer results remain exact.
- B-spline parameter normalization, span selection, basis arithmetic, pole traversal, weight defaults, denominator handling, accumulation order,
  derivative scaling, and return shapes remain exact.
- No tolerance, predicate, sampling, scheduling, worker-count, or rendering change is allowed.
- Surface and topology caches remain internal. No cache state is attached to importer result objects or serialized output.

## Fallback and Failure Behavior

- Invalid edge inputs continue to fail at the same ownership boundary; the index must not silently repair malformed triangles.
- Missing or retired queue records are discarded internally and never returned as live candidates.
- A missing evaluation context uses the existing evaluator.
- Unsupported or degenerate contextual evaluation falls back to the existing generic result or its current `null` result as appropriate.
- The optimization does not catch and suppress parser, mesher, worker, or renderer exceptions.
- Each implementation stage is a separate commit on `main`. No branch or worktree is created. A stage that changes exact output is reverted.
  A stage that improves its focused three-run median by less than `10%`, or slows the complete-gallery median by more than `3%`, is not retained
  without new trace evidence proving that it is necessary for the combined target.

## Test-Driven Implementation Strategy

### Numeric adjacency and queue

Before production changes, extend focused tests with a test-owned reference implementation of the current string index and snapshot queue.
Run deterministic and seeded-random triangle replacement sequences through both implementations and compare after every batch:

- triangle arrays and affected canonical keys;
- live-record keys, endpoint indexes, incident entries, ranks, and versions;
- stable descriptor identities for unchanged slots;
- ordered record enumeration;
- queue size semantics required by compatibility callers; and
- the complete sequence of live records returned under updates, retirement, reinsertion, rank changes, and duplicate enqueue attempts.

Add targeted flip cases covering unchanged local edge slots, multiple replacements in one batch, boundary edges, non-manifold adjacency,
constrained edges, and crossing-constraint replay. Observe the new numeric/indexed expectations fail against the unmodified production code
before implementing them.

### Contextual B-spline evaluation

Add synthetic generic surfaces covering:

- rational and non-rational control grids;
- periodic and non-periodic U/V axes;
- degrees one through representative higher degrees;
- exact boundaries, interior parameters, repeated parameters, and multiple parameters in one span;
- point, first-derivative, and second-derivative evaluation;
- degenerate spans and unsupported structures; and
- mutation between independent context-free evaluations.

Compare contextual and generic point/derivative results with exact deep equality, not an epsilon. Instrument Bohm conversion, control-index
resolution, and nested-cache access so repeated same-span contextual evaluations prove the expensive preparation happens once. Add source
guards that forbid composite string keys in the new hot path and prevent fixture-specific production logic.

### Repository and browser verification

After every production stage, run its focused tests and exact importer locks. After all `src` changes, run `npm run test:src` and
compare the result with the current baseline of 657 tests: 542 passing, 101 known failures, 9 skipped, and 5 TODO. No new failure is accepted.

The four isolated importer-result digests must remain:

- `moon_buggy.stp`: `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba`;
- `piston.stp`: `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`;
- `mycami2.stp`: `d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59`;
- `nasty_cheese.stp`: `7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291`.

Three fresh complete-gallery runs must each finish 54 models and 108/108 cards with zero new page or console errors, retain the existing
34 match / 15 mixed / 5 known-reference inventory, and preserve canonical structural projection SHA-256
`21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` after excluding volatile timing rows.

## Performance Gates

1. Capture a fresh three-run full-gallery baseline before production edits and report environmental variance relative to the existing
   `161.017 s` median.
2. After the numeric adjacency/queue stage, capture focused legalization benchmarks and a new CPU profile. The combined mutable-index and
   candidate-queue self-time must fall materially. Retention requires at least a `10%` focused median improvement and no more than a `3%`
   complete-gallery median regression unless the trace proves that the stage is necessary for the combined target.
3. After the contextual B-spline stage, capture focused point/derivative benchmarks and a new CPU profile. Repeated Bohm conversion for a
   cached span pair must disappear from the repeated-sample call tree. Retention requires at least a `10%` focused median improvement and no
   more than a `3%` complete-gallery median regression unless the trace proves that the stage is necessary for the combined target.
4. Capture three isolated post-change runs for the four locked models and report medians without overlapping imports.
5. Capture three complete post-change gallery runs. Acceptance requires a median no greater than `128.814 s`; the stretch target is
   `120.763 s`.
6. Report measured wall-clock, active CPU, memory behavior, exact digests, known test debt, and any target miss without substituting estimates
   for measurements.

## Documentation and Commit Scope

Implementation steps and measured results will be recorded in a companion plan under `docs/plans/`. Work is performed directly on the
current `main` checkout. No task branch or worktree may be created, including when unrelated user changes make the checkout dirty. Unrelated
changes must be preserved.
