# Replay And Triangle-Index Rendering Performance Design

## Goal

Reduce the remaining `src` STEP rendering time substantially without changing rendering output, sampling decisions, numeric tolerances,
triangle ordering, worker concurrency, or peak-memory policy.

The pass targets the dominant costs left after the AP203 trace-follow-up work:

- paired triangle replacement and finalization in `MutableTriangleEdgeIndex` on `moon_buggy.stp`;
- replay-state construction and triangle attachment on `ph4m3-st.stp`;
- eager full-triangle adjacency construction during point insertion;
- associated short-lived allocation and garbage-collection pressure.

## Baseline Evidence

The final profiles from the preceding pass measured these relevant self-time clusters:

| Contributor                                            | `moon_buggy.stp` | `ph4m3-st.stp` |
| ------------------------------------------------------ | ---------------: | -------------: |
| Indexed triangle replacement and finalization          |        `3.362 s` |       `222 ms` |
| Replay triangle attachment from nodes and edge infos   |            small |      `1.593 s` |
| Replay link lookup during triangle attachment          |            small |       `647 ms` |
| Replay-state construction excluding the above children |            small |       `305 ms` |
| Full triangle-edge adjacency construction              |         `419 ms` |      `1.003 s` |
| Mutable triangle-index construction                    |          `73 ms` |       `482 ms` |

The locked isolated medians are `34.341 s` for `moon_buggy.stp` and `14.865 s` for `ph4m3-st.stp`. The complete compare-gallery median is
`120.589 s`. The previous queue, cubic-basis, cache-locality, and caller-participation changes moved their intended costs, so this pass does
not reopen them.

## Constraints

- Work directly on the current `main` checkout. Do not create a branch or worktree.
- Keep the current compare-import pool width and two total mesh lanes per active import.
- Do not increase the browser worker or memory ceiling.
- Do not change tolerances, numeric predicates, surface sampling, subdivision, topology decisions, or rendering quality.
- Preserve ordered link IDs, triangle IDs, deletion reuse, packed-map export order, incident-rank order, and candidate-queue behavior.
- Keep existing public and internal compatibility shapes available to current callers.
- Do not introduce fixture names, coordinates, model labels, allowlists, templates, or model-specific behavior into production code.
- Remove any optimization stage that is correct but does not produce a repeatable measured improvement.

## Considered Approaches

### 1. Staged invariant-preserving fast paths

Keep the existing replay-state maps and triangle-index contracts authoritative, while adding specialized paths for the measured bulk-build and
paired-flip operations. Defer adjacency construction until it is needed. This approach directly attacks the new profile leaders while keeping
the observable state and fallback behavior unchanged.

This is the selected approach.

### 2. Packed replay-state replacement

Replace replay maps and object records with packed arrays or typed arrays. This could reduce allocation further, but it would make ordered
ID reuse, deletion behavior, map iteration, cloning, debugging, and compatibility surfaces part of a large representation migration. The
correctness risk is disproportionate to the current measured need.

### 3. Further B-spline specialization only

Continue specializing non-cubic basis and derivative evaluation. This remains a possible later pass, but the new profiles show replay and
triangle-index work as the more concentrated opportunity. A kernel-only pass would leave the current leading allocation and bookkeeping costs
untouched.

## Selected Architecture

The implementation consists of three independently testable and independently retainable stages.

### Stage 1: Lazy point-insertion adjacency

`insertPointIntoConstrainedTriangulationWithOrder` currently builds a complete edge-adjacency map before it knows whether the inserted point
touches an existing edge. The adjacency is only consumed when exactly one triangle edge is touched.

Move adjacency construction into that one-edge branch. Interior insertions, duplicate points, vertex touches, missing points, and constrained
edge exits must return or continue without constructing it. When the branch is taken, use the same `buildTriangleEdgeAdjacency` function and
the same edge key, incident ordering, and neighbor checks as today.

This stage changes only when an existing read-only data structure is constructed. It does not change any geometric decision.

### Stage 2: Indexed bulk replay-state construction

Add a small replay-state indexing component that resolves an unordered numeric endpoint pair to a live link ID without allocating a canonical
string key for every lookup. The existing `links`, `linkIdsByKey`, `nodeLinks`, `triangles`, `deletedLinkIds`, `nextLinkId`, and
`nextTriangleId` collections remain authoritative and retain their current shapes.

The numeric endpoint index is derived acceleration state stored in a module-local `WeakMap` keyed by the replay-state object, so the replay
state's own keys and compatibility shape remain byte-for-byte unchanged:

- it is initialized for replay states created by production constructors;
- States created by tests or compatibility callers can build it lazily from authoritative links;
- link creation registers both the authoritative string key and numeric lookup;
- link removal unregisters the numeric lookup while preserving the current deleted-ID queue behavior;
- clone and remap operations explicitly rebuild the index from their authoritative result links;
- a missing or inconsistent cache entry falls back to the authoritative map lookup and repairs the index.

`createReplayTriangulationState` receives a bulk-build path. It seeds boundary links in the exact existing order, visits input triangles in the
exact existing order, preserves requested positive triangle IDs under the existing uniqueness rules, and attaches the three incident links
without the transient `edgeInfos`, mapped edge-ID, mapped orientation, and duplicate slice arrays used by the incremental helper chain.

Only the final link and triangle records are allocated. The existing incremental `ensureReplayStateLink`, `addReplayStateTriangleFromNodes`,
and `addReplayStateTriangleFromEdgeInfos` contracts remain available for mutations and compatibility callers. Their implementations share the
numeric resolver and scalar attachment primitive with the bulk builder so every mutation follows one synchronization path.

### Stage 3: Fixed-size paired triangle replacement

`replaceTrianglePairIndexedReusable` already has a dedicated API but currently routes through the generic variable-count event collector twice,
then rescans the collected events during finalization. Legalization always replaces two distinct incident triangles and affects at most six
old slots and six new slots.

Add a paired implementation that:

1. validates both triangle indexes and resolves the six replacement edge IDs before changing live membership;
2. records the six old slot edge IDs in reusable fixed-size scratch storage;
3. preserves the current unique affected-edge order: first triangle old edges, first triangle new edges, second triangle old edges, then second
   triangle new edges;
4. detaches and attaches only slots whose edge ID changes;
5. computes net membership change directly from each affected edge's old and new slots instead of building and quadratically rescanning event
   arrays;
6. preserves ascending incident ranks, record rank, monotonic version increments, live-record order, retired-edge order, stable numeric edge
   identity, and transferred triangle ownership;
7. returns the same scratch-backed change-set object and arrays as today.

If paired preconditions are not satisfied, the method falls back to the existing generic indexed replacement before changing triangle
membership. The generic `replaceTrianglesIndexed` behavior remains the reference implementation.

## Component Boundaries

- `03-build-replay-boundary-base-triangles.mjs` owns the lazy adjacency timing change.
- A focused replay-state indexing module owns numeric endpoint lookup, authoritative-map repair, and scalar link resolution. It must not own
  geometric predicates or triangle-order policy.
- `04-collect-replay-cavity-loop-edges.mjs` retains replay orchestration and compatibility exports while using the indexing component.
- Replay deletion, cloning, and remapping callers synchronize or rebuild derived lookup state through the indexing component rather than
  manipulating it independently.
- `mutable-triangle-edge-index.mjs` owns the paired fixed-size delta path and the unchanged generic fallback.

The new module keeps the already-large structured replay files from accumulating another unrelated indexing responsibility.

## Data Flow

### Point insertion

1. Inspect the point and locate the containing triangle exactly as today.
2. Classify touched triangle edges.
3. Return through duplicate, vertex-touch, constrained-edge, or ordinary interior paths without building adjacency when adjacency is unused.
4. Only for one free touched edge, build adjacency and resolve the opposite incident triangle using the existing logic.

### Replay-state bulk build

1. Create the authoritative replay-state collections and empty numeric endpoint index.
2. Allocate frontier link IDs in the existing traversal order.
3. Iterate triangles and requested triangle IDs in their existing order.
4. Resolve each triangle's three links through numeric endpoints, registering authoritative keys only for newly allocated links.
5. Allocate one final triangle record and attach its ID to each link.
6. Add persistent replay-only free links through the same resolver.
7. Register the numeric acceleration index in the module-local `WeakMap` and return the unchanged replay-state object shape.

### Paired legalizer flip

1. The candidate queue selects the same live shared-edge record.
2. The legalizer evaluates the same geometric flip predicate.
3. The paired index validates and precomputes old/new numeric edge membership.
4. It commits the two triangle replacements and fixed-size membership delta.
5. It returns live and retired records in the same order, and the candidate queue receives the same remove/upsert sequence.

## Failure And Recovery Behavior

- Invalid or unsupported paired input uses the generic reference path before membership mutation.
- Numeric replay lookup misses use the authoritative string-key map and repair derived state.
- A stale numeric lookup whose authoritative link is absent is removed and resolved through the authoritative path.
- Derived replay indexes are never serialized as required output and never determine traversal order.
- No stage may return partial geometry, relaxed parity, incomplete rendering, or a lower-quality mesh to recover performance.
- Existing importer and worker error propagation remains unchanged.

## Test Strategy

Implementation follows test-driven development.

### Lazy adjacency

- Add insertion tests for ordinary interior points, one-edge touches, constrained-edge touches, vertex touches, duplicate points, and missing
  points.
- Verify output triangles, triangle orders, and next-order values against the current behavior.
- Add a source-level contract proving the adjacency call remains inside the `touchedEdges.length === 1` branch, plus a large deterministic
  interior-insertion timing check that would expose a restored eager full-adjacency build.

### Replay-state indexing and bulk build

- Compare bulk construction with a reference incremental builder over deterministic synthetic triangulations.
- Compare link IDs, endpoints, orientation signs, frontier flags, triangle incident IDs, node adjacency, triangle IDs, deleted IDs, next IDs, and
  exported packed-map order.
- Exercise link deletion and ID reuse, cache repair, states without derived indexes, clone, remap, and persistent free-link input.
- Preserve the node order used to assign circumcircles and existing replay outcomes.

### Paired replacement

- Extend deterministic randomized flip comparisons between `replaceTrianglePairIndexedReusable` and `replaceTrianglesIndexed`.
- Compare affected edge IDs, live record IDs/ranks/versions, retired edge IDs, incident ranks, compatibility descriptors, stable edge IDs, and
  final triangles after every flip.
- Cover unchanged slots, an edge retired then recreated, different incident-rank order, repeated flips, and fallback preconditions.

## Correctness Gates

- Run focused tests after each stage and the combined changed-area suite after integration.
- Run `npm run test:src`; the known failure, skip, and TODO inventories must not increase.
- Preserve the complete serialized-result SHA-256 and geometry summary for:
    - `moon_buggy.stp`: `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba`;
    - `piston.stp`: `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`;
    - `mycami2.stp`: `d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59`;
    - `nasty_cheese.stp`: `7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291`;
    - `ph4m3-st.stp`: `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d`;
    - `st203-bapl.stp`: `e1785dae12090e53e397553b2574b18f6c26b06aab8265162d3e8fba46858f0f`.
- Preserve the complete-gallery timing-free structural SHA-256
  `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`.

## Performance Gates

- Measure at least three fresh isolated runs per locked model and compare sorted medians with the committed `0.0.30` baseline.
- Require at least an 8% median improvement on both `moon_buggy.stp` and `ph4m3-st.stp`.
- Do not retain a stage that causes a repeatable regression greater than 5% on `piston.stp`, `mycami2.stp`, `nasty_cheese.stp`, or
  `st203-bapl.stp` without a separately approved tradeoff.
- Capture fresh CPU profiles showing that the targeted replacement/finalization and replay-construction costs moved rather than merely shifting
  attribution to equivalent work.
- Capture three complete gallery runs from the verified current checkout.
- Require a complete-gallery median of `113.391 s` or less, with 108/108 cards, 34 match / 15 mixed / 5 reference-issue summaries, zero browser
  errors, and the canonical gallery digest.

## Release And Hygiene

- Format only files changed by this pass and run `git diff --check`.
- Record focused, full-suite, isolated-model, profile, and browser-gallery evidence in the implementation plan results.
- Update `package.json` and `package-lock.json` to `0.0.31` only after the correctness and performance gates pass.
- Verify the final package with `npm pack --dry-run --json`.
- Commit directly to `main`; do not create or retain branches or worktrees.

## Non-goals

- Increasing import-worker or mesh-worker concurrency.
- Increasing peak-memory allowances.
- Introducing a packed or transferable geometry representation.
- Changing rendering presentation, progressive delivery, or viewer behavior.
- Fixing inherited geometry-parity failures unrelated to this performance pass.
- Adding fixture-specific production logic.
