# AP203 rendering performance follow-up design

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

The [implementation and measurements](2026-07-14-ap203-rendering-performance-second-pass-implementation.md#measured-results)
show how incremental edge legalization and queue deduplication affected import time and gallery rendering.

## Goal

Target at least another `1.5x` reduction in the full `steptools-ap203` compare-gallery median beyond the existing `2.0936807978x` speedup while preserving the current importer output, deterministic triangle order, browser rendering, and test behavior.

Work directly on `main`. Do not create a task branch or worktree, including when unrelated changes make the checkout dirty.

## Current Evidence

The DevTools trace `Trace-20260714T223523.json.gz` covers `169.527767` seconds of the merged optimized implementation using the archived AP203 gallery (`79b3499ecd01:test/testfiles/steptools-ap203`).

Its source locations prove that it contains the first optimization pass:

- `enforceConstrainedPlanarLoopEdges` starts at line 180;
- `collectRankedCrossingEdgeKeys` starts at line 346;
- `flipFirstEdgeCrossingConstraint` starts at line 418.

The renderer main thread was active for only `0.580` seconds and idle for `168.947` seconds. Three.js self time was negligible. The remaining bottleneck is therefore mesh generation, not DOM or GPU rendering.

Across the nested `src` mesh workers, the trace recorded `449.275` active CPU-seconds. The dominant self-time was:

| Hotspot | CPU time | Share of mesh-worker CPU |
| --- | ---: | ---: |
| `buildTriangleEdgeAdjacency` | `171.077 s` | `38.08%` |
| `legalizeConstrainedDelaunayEdgesWithOrder` | `81.275 s` | `18.09%` |
| `insertPointIntoConstrainedTriangulationWithOrder` | `53.008 s` | `11.80%` |

Call-tree attribution shows that almost all adjacency cost occurs inside `legalizeConstrainedDelaunayEdgesWithOrder`; only about `0.032` seconds came from the insertion function's one initial adjacency lookup. The expensive path repeatedly rebuilds every edge record and scans from the beginning after each Lawson flip.

## Constraints

- Preserve exact triangle arrays, triangle-order payloads, mesh counts, hierarchy, colors, units, and serialized importer output.
- Preserve the current deterministic rule: each legalization iteration flips the lowest-ranked currently illegal unconstrained edge.
- Do not change geometric tolerances, Delaunay predicates, insertion order, candidate filtering, or fixture-specific behavior.
- Do not increase browser worker counts during the first follow-up pass.
- Keep all production logic generic and structural.
- Treat existing face-8920, collapsed-half-turn, SOT/gallery, and unavailable baseline-WASM failures as known debt; introduce no new failures.

## Options Considered

### 1. Incremental Lawson edge index and candidate queue

Build one mutable edge index at legalizer entry, seed a ranked candidate queue once, and update only records touching the two flipped triangle slots. Requeue changed records with lazy invalidation and snapshot de-duplication.

This directly removes the trace's dominant repeated full rebuild while retaining the current edge rank and flip selection. It reuses the already tested `MutableTriangleEdgeIndex` and `RankedEdgeCandidateQueue` abstractions. This is the recommended first pass.

### 2. Increase browser mesh-worker concurrency

Raise the current two-mesh-workers-per-import limit. This is mechanically small but does not address the quadratic work. The trace already shows three long mesh jobs executing concurrently, and additional workers would increase memory pressure and contention without guaranteeing more runnable face jobs.

This remains a second-pass option only if the new profile shows queued independent jobs and idle CPU after the algorithmic fix.

### 3. Persistent triangulation and spatial point location

Keep a mutable triangulation across all point insertions and add a spatial index for containing-triangle lookup. This could reduce the insertion function's `53.008` seconds, but it changes deletion, compaction, and first-containing-triangle semantics across the most parity-sensitive replay path.

This is deferred until a post-first-pass trace proves it is the next dominant cost and focused equivalence tests can lock the selection order.

## Pass One: Incremental Deterministic Legalization

### Pre-change baseline

Before editing production code, measure `rear.stp` three times because the largest-first scheduler dispatches it at trace start. Capture a focused CPU profile for that single import. If Lawson legalization accounts for less than `30%` of its active mesh CPU, repeat the single-model profile with the next model active in the gallery trace until one reproduces the hotspot. That first reproducing input is the selected affected model used by the pass-one performance gate.

### Mutable state

`legalizeConstrainedDelaunayEdgesWithOrder` will create one copied triangle array and one `MutableTriangleEdgeIndex` over that array. Triangle orders remain in their current parallel array and are not changed by flips.

The mutable index's record rank is the earliest live triangle-slot rank, matching the insertion order of a freshly rebuilt adjacency map. The legalizer will use record fields for shared vertex indexes rather than parsing the edge key.

### Candidate processing

Seed a `RankedEdgeCandidateQueue` with every current edge record. Maintain a pending snapshot set keyed by edge key, rank, and version so an unchanged live snapshot is queued at most once.

For each candidate in rank order:

1. Skip constrained edges and records without exactly two incident triangles.
2. Resolve both opposite vertices and run the existing `shouldFlipUnconstrainedDiagonal` predicate unchanged.
3. If the edge is legal, discard that snapshot. Its legality cannot change until one of its incident triangle slots changes.
4. If the edge is illegal, replace the same two triangle slots through `MutableTriangleEdgeIndex.replaceTriangles`.
5. Requeue every live record returned in the affected-key set. This includes edges whose opposite vertex changed even when their edge endpoints and incident slots remained stable.
6. Continue until the queue contains no illegal edge or the existing safety limit is reached.

This produces the same choice as rebuilding and rescanning: an unaffected legal edge remains legal, while every edge whose predicate inputs can change is requeued. The heap always selects the lowest live rank after lazy invalidation.

### Small local arithmetic improvement

Replace `resolveOppositeTriangleVertex`'s callback-based `Array.find` with three explicit comparisons. This preserves its return value while removing the helper and anonymous-callback cost visible in the trace.

## Intermediate Measurement Gate

After pass one:

1. Run focused mutable-index, legalization, constrained-replay, reference-bridge, and compare-worker tests.
2. Run `npm run test:src` and record the exact known failures rather than claiming the suite green.
3. Verify the locked AP203 importer-result digest and compare-page structural projection.
4. Measure the affected import/profile fixture at least three times and use the median.
5. Capture a fresh DevTools CPU trace from merged `main`.

The second implementation pass begins only after the new trace identifies the new dominant call path.

## Pass Two: Evidence-Selected Follow-Up

Choose exactly one next optimization family from the post-pass-one trace:

- containing-triangle lookup and array copying in point insertion;
- B-spline basis/surface evaluation caching;
- bounded worker scheduling, but only with proven queued jobs and CPU headroom;
- another newly dominant structural path revealed by the trace.

The second pass must use the same sequence as the first: lock observable behavior in tests, implement a generic structural improvement, run focused and repository-owned verification, and remeasure. Do not bundle two unrelated hotspot changes into the second pass.

## Testing Strategy

Add deterministic legalizer tests that compare the incremental implementation with a test-owned reference implementation of the current rebuild-and-rescan algorithm. Cover:

- no-flip input;
- one flip;
- multiple flips where a previously legal affected edge becomes illegal;
- constrained edges;
- equal-rank and stale candidate snapshots;
- non-manifold or boundary edge records;
- exact triangle and triangle-order arrays.

Retain the complete importer-result digest test as the strongest production-path lock. Browser verification must compare structural projections with render-time fields removed and require zero new page or console errors.

## Acceptance Criteria

Pass one is accepted when:

- the incremental legalizer produces byte-equivalent triangle and triangle-order arrays for all focused reference cases;
- the locked AP203 importer digest is unchanged;
- no new test failure appears;
- `buildTriangleEdgeAdjacency` plus full-map rescanning account for less than `5%` of nested mesh-worker CPU in the new trace;
- the selected affected-model median is at least `30%` lower than its pre-pass-one median.

The complete two-pass effort is accepted when:

- a fresh three-run full-gallery median is at most `368,485 ms`, another `1.5x` improvement over the existing `552,728 ms` median;
- all three runs complete 108/108 cards with the same structural projection and no browser errors;
- the final report separates exact measured speedup from theoretical estimates;
- existing known parity debt is reported unchanged unless directly fixed by a general rule.
