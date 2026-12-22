# AP203 Rendering Performance Design

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

## Status

Implemented on 2026-07-14. The Node performance, three-run-median browser 2x, and complete-browser structural-parity gates pass. The
repository-wide suite criterion remains unmet because of documented untouched test debt and the missing baseline WASM build.

## Context

The DevTools performance trace `Trace-20260714T105306.json.gz` captures the compare page for
the archived AP203 gallery (`79b3499ecd01:test/testfiles/steptools-ap203`). The trace is about 1.02 GB uncompressed and shows that browser layout, paint, and Three.js rendering are not the material costs. Layout and paint together account for less than 0.25 seconds in the captured interval.

The dominant stall is the `src` import of `2827056.stp`:

- The compare page waits about 79.8 seconds between starting `2827056.stp` and starting the next model.
- The same model takes about 51.0 seconds in the repository's Node profiling harness.
- The current result contains 1 mesh, 17,318 triangles, and 16,618 vertices.
- In the profiled mesh worker, about 34.7 seconds are spent rebuilding complete triangle-edge adjacency maps, 23.8 seconds are spent rescanning all edges for the next crossing constraint, 6.1 seconds are spent in garbage collection, and about 10.4 seconds are spent in the surrounding constrained-edge recovery operations.

The compare page also creates a two-worker `src` import pool but awaits one model pair before enqueueing the next pair. Gallery-level import concurrency therefore remains unused.

## Goals

1. Make the dominant `2827056.stp` constrained-triangulation path at least 8 times faster than the measured 51.0-second Node baseline.
2. Make the complete 54-model, 108-card AP203 compare gallery at least 2 times faster than its fresh pre-change wall-clock baseline.
3. Preserve the exact importer result: mesh ordering, vertex ordering, index ordering, normals, colors, `brep_faces`, hierarchy, units, and face-parity output.
4. Preserve the current deterministic constrained-edge selection order and all existing cavity fallbacks.
5. Keep every optimization generic and derived from topology and triangulation structure. No file-name, folder-name, model-name, coordinate-template, or fixture-specific production logic is permitted.
6. Ship the release-facing library optimization with a patch-version update in `package.json`.

## Non-goals

- Changing tessellation tolerances, deflection, surface sampling density, or rendering quality.
- Replacing the ordered constrained-triangulation algorithm with a different triangulator.
- Lazy-loading only visible cards as a substitute for completing the compare gallery.
- Increasing worker counts without bounds.
- Optimizing WASM internals in this change.

## Pass One: Deterministic Constrained-Triangulation Index

### Problem

`enforceConstrainedPlanarEdge` currently rebuilds `buildTriangleEdgeAdjacency(triangles)` on every flip attempt. It then iterates the rebuilt map from the beginning to find the first eligible edge crossing the target constraint. This repeats work over the whole triangulation even though a flip replaces only two triangles.

The order of that scan is observable. `Map` insertion order is the order in which an undirected edge is first encountered while scanning triangle index and then triangle-local edge index. Changing that order can select a different legal flip and change the resulting mesh.

### Mutable edge index

Add a focused internal module that owns a mutable index over one triangle array. Each undirected edge record stores:

- its stable canonical edge key and endpoint indexes;
- its incident triangle slots;
- its first-slot rank, calculated as `triangleIndex * 3 + edgeIndex`;
- a monotonically increasing version used to invalidate stale candidate-queue entries.

The index is built once before constrained-loop replay. Replacing two flipped triangles removes their six old slots, adds their six new slots, and recomputes only the affected edge records. The first-slot rank exactly reproduces the ordering of a freshly rebuilt adjacency map.

The index provides constant-time target-edge existence checks and returns the same incident triangle entries as `buildTriangleEdgeAdjacency` in ascending slot order.

### Crossing candidate queue

When a requested constraint is already present, recovery returns immediately without scanning the triangulation.

When it is missing, construct a min-priority queue once for that constraint by scanning the current indexed edges in first-slot order and retaining geometrically crossing edges. Queue entries contain the edge key, first-slot rank, and index version.

After a flip, only affected edge records are reconsidered. Stale entries are ignored when their stored version or rank no longer matches the live record. An edge skipped because its adjacent triangles changed is reinserted by the local index update; an unchanged ineligible edge cannot become eligible without such a local change. Locked constraints only accumulate, so a candidate skipped because it is locked never needs to be revived.

The existing convexity, proper-intersection, and locked-frontier predicates remain unchanged. The queue changes lookup cost only; it does not change eligibility or the selected first eligible edge.

### Cavity fallback

The existing cavity recovery remains the authoritative fallback when no eligible flip exists or the iteration budget is exhausted. If cavity recovery returns a replacement triangle array, rebuild the mutable edge index from that array before continuing with later constraints. This keeps fallback behavior unchanged while preventing stale state.

### Module boundaries

- A new edge-index module contains mutable adjacency records and the ranked candidate queue.
- `planar-holed-delaunay.mjs` continues to own planar-domain predicates, flip eligibility, cavity recovery, and output filtering.
- The existing general `buildTriangleEdgeAdjacency` function remains available to other meshing paths and serves as the reference implementation in equivalence tests.

## Pass Two: Bounded Gallery Pipelining

### Problem

`initializeComparePage` creates all card DOM in stable manifest order and creates bounded per-importer worker pools. It then awaits both cards for one model before submitting the next model. The `src` pool is configured for two importer workers, but the sequential outer loop keeps at most one of them busy.

### Scheduling change

Submit all STEP comparison-state jobs without awaiting the previous model. The existing worker pools remain their concurrency controller:

- at most two `src` importer workers;
- at most one WASM importer worker;
- at most two nested mesh workers per active `src` import, as currently configured.

VRML previews bypass the worker scheduler, so they retain an explicit maximum comparison-state concurrency of one. STEP scheduling seeds the
FIFO queue with the one state having the greatest finite nonnegative manifest `sizeBytes`; every other state retains manifest order. This
largest-single-input-first pass was selected from completed per-card timing evidence to reduce the two-worker tail. A full descending size
sort was evaluated and rejected because its reconstructed makespan was worse.

Each model still waits for its own importer cards before calculating that model's face-parity summary. Cards and comparison sections remain in manifest order because all DOM nodes are created before imports begin. Status counters update when each card settles, and the scheduler is terminated only after all submitted jobs settle.

The single-model `?model=` route behaves as before.

### Failure behavior

A failed card remains local to its model and importer. It updates the existing failed-card UI and increments the page failure count without cancelling unrelated queued models. A top-level manifest or browser-environment error retains the existing fatal-page behavior.

## Testing Strategy

### Pass-one tests

1. Build the mutable index for synthetic triangulations and compare every edge record and incident slot against `buildTriangleEdgeAdjacency`.
2. Replace triangles through representative legal flips and verify the incremental index still equals a fresh rebuild.
3. Verify ranked crossing candidates select the same first eligible edge as the baseline full-map scan before and after local flips.
4. Capture the current `2827056.stp` importer output digest before production changes. Assert the optimized result preserves the full mesh arrays and metadata digest, not only vertex and triangle counts.
5. Run existing planar, structured B-spline, AP203, and full `src` tests.

### Pass-two tests

1. Use deferred fake import jobs to prove a later model is submitted before the first model resolves.
2. Verify the existing pool bounds are still respected and every model waits for its own cards before parity calculation.
3. Verify failures do not prevent later queued models from completing.
4. Run the compare-page static tests and a real browser sanity check.

### Visual and parity verification

- Compare pre-change and post-change screenshots for representative AP203 cards, including `2827056.stp` and difficult torus/B-spline fixtures.
- Compare face-level parity counters for the full gallery.
- Run `npm run test:src` after pass one and after pass two.
- Run `npm test` after the final browser/example change.

## Performance Verification

Use fresh processes and the same machine for all comparisons.

1. Run the Node profiling harness for `2827056.stp` at least three times before and after pass one and compare medians.
2. Measure navigation-to-108-cards-settled time for the AP203 compare page at least three times before pass two and after pass two.
3. Record a post-change DevTools performance trace and confirm that complete adjacency rebuilds and global crossing-edge scans no longer dominate the `2827056.stp` mesh worker.
4. If the pass-one target is not met, profile the optimized path before making another algorithmic change. Do not compensate by altering tessellation or increasing unbounded concurrency.

## Measured Results

The locked `2827056.stp` result is 1 mesh, 17,318 triangles, 16,618 vertices, and digest
`1d59b214c94c80d105dc400e2b19554a29af83ae31a362e4449ad572ab6b57af`. The original fresh-process Node baseline was approximately
51.0 seconds.

### Indexed constrained-replay pass

The first hot-path pass produced these three fresh-process results:

| Run | Profiler elapsed | Wall time |       Maximum RSS |
| --- | ---------------: | --------: | ----------------: |
| 1   |         1,460 ms |    1.58 s | 212,746,240 bytes |
| 2   |         1,446 ms |    1.56 s | 200,245,248 bytes |
| 3   |         1,468 ms |    1.59 s | 211,009,536 bytes |

The median wall time was 1.58 seconds, a 32.3x speedup over the 51.0-second baseline. The peak maximum resident set size was 212,746,240
bytes. All three runs produced the locked digest and exact mesh, triangle, and vertex counts.

### Incident-slot allocation pass

The post-pass-one CPU profile `output/profiles/CPU.20260714.135743.3799.0.001.cpuprofile` measured the remaining new-path self-time cluster in
`MutableTriangleEdgeIndex`: `#attachTriangle` 230.0 ms, `replaceTriangles` 173.4 ms, `#capturePreviousRecord` 117.4 ms, and indexed `get`
108.5 ms. Mutable-index self time totaled 683.0 ms and garbage collection accounted for 60.3 ms.

The bounded second pass reuses each triangle's three incident-slot descriptors, copies descriptor references rather than cloning descriptor
objects for pre-replacement snapshots, and detaches descriptors by identity rather than creating filtered arrays. It does not change edge
keys, ranks, versions, triangle arrays, predicates, tolerances, iteration limits, fallback behavior, or output order.

The post-change CPU profile `output/profiles/pass-two/CPU.20260714.135942.12185.0.001.cpuprofile` reduced mutable-index self time to 627.5 ms,
an 8.1% reduction. `#attachTriangle` fell to 203.1 ms, `replaceTriangles` to 154.3 ms, and `#capturePreviousRecord` to 105.0 ms. Indexed
`get` measured 124.5 ms and garbage collection measured 66.5 ms in this sample.

The three final fresh-process results were:

| Run | Profiler elapsed | Wall time |       Maximum RSS |
| --- | ---------------: | --------: | ----------------: |
| 1   |         1,562 ms |    1.70 s | 200,638,464 bytes |
| 2   |         1,490 ms |    1.60 s | 203,669,504 bytes |
| 3   |         1,450 ms |    1.56 s | 191,512,576 bytes |

The median wall time was 1.60 seconds and the median profiler elapsed time was 1,490 ms. This remains a 31.9x speedup over the 51.0-second
baseline but is 1.3% slower than the first pass's 1.58-second wall-time median, so no second-pass wall-time improvement is claimed. The peak
maximum resident set size was 203,669,504 bytes. Every run retained the locked digest and exact mesh, triangle, and vertex counts. The
remaining measured new-path hotspot is local mutable-index maintenance, led by `#attachTriangle`; further changes are not justified by the
already-satisfied performance ceiling and the small absolute cost.

### Browser gallery and rendering-parity pass

The optimized worktree server ran on port 8081. Each full-gallery measurement used a fresh named Playwright CLI browser session, started its
timer immediately before navigation to the AP203 gallery, and stopped only when the page status began with
`Processed 108 of 108 cards`.

| Run | Raw elapsed | Final status                             | Ready | Failed | Console/page errors |
| --- | ----------: | ---------------------------------------- | ----: | -----: | ------------------: |
| 1   |  589,427 ms | `Processed 108 of 108 cards, 108 ready.` |   108 |      0 |                   0 |
| 2   |  580,680 ms | `Processed 108 of 108 cards, 108 ready.` |   108 |      0 |                   0 |
| 3   |  572,652 ms | `Processed 108 of 108 cards, 108 ready.` |   108 |      0 |                   0 |

The initial three-run optimized median was 580,680 ms, or 580.680 seconds. A later complete acceptance capture superseded the earlier
incomplete baseline timing:

- The completed base artifact `output/playwright/final-evidence/baseline-complete.json` records revision `db44d91`, start
  `2026-07-14T16:05:13.376Z`, completion `2026-07-14T16:24:30.612Z`, and elapsed time `1,157,236 ms`.
- The completed intermediate artifact `output/playwright/final-evidence/head-complete.json` records revision `ad94ee2` and elapsed time
  `582,433 ms`: `1.9868997807x` faster and a `49.670335%` reduction. It missed the exact 2x threshold by `3,815 ms`.
- Completed per-card timing showed that moving only the largest input to the two-worker FIFO head predicted an approximately `556.7 s`
  makespan. A full descending size sort predicted a worse makespan and was rejected in favor of the generic stable-remainder rule.
- The largest-first revision `3af438498d2f009b6e38c5e6f8e6a579f92f6954` completed three final runs:

| Artifact                           | Started                    | Completed                  | Raw elapsed |
| ---------------------------------- | -------------------------- | -------------------------- | ----------: |
| `head-largest-first-complete.json` | `2026-07-14T16:46:44.967Z` | `2026-07-14T16:56:02.367Z` |  557,400 ms |
| `head-largest-first-run2.json`     | `2026-07-14T17:02:07.068Z` | `2026-07-14T17:11:19.796Z` |  552,728 ms |
| `head-largest-first-run3.json`     | `2026-07-14T17:12:07.584Z` | `2026-07-14T17:21:19.988Z` |  552,404 ms |

The sorted final times are `552,404 ms`, `552,728 ms`, and `557,400 ms`, giving a `552,728 ms` median. The exact median speedup is
`2.0936807977884238x`, with a `52.23722732441784%` wall-time reduction. The exact 2x threshold is `578,618 ms`; the median finishes
`25,890 ms` below it. The completed browser median 2x gate therefore passes.

The complete baseline and all three final runs contain 54 models, 108/108 ready cards, 34 exact-match summaries, 15 mixed summaries, 5
known-reference summaries, and zero page or console errors. For structural parity, all four artifacts were reduced to the following
canonical projection, which excludes only the volatile `Total render time` metadata through each card's `structuralMetadata`:

```text
{
    status,
    modelCount,
    cardStates,
    summaryStates,
    sections: [name, summary, parity, cards: [engine, state, structuralMetadata]]
}
```

The base and all three final projections have the identical SHA-256 digest
`21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`, and direct base/final byte comparison returned `cmp` exit `0`. The 15
mixed and 5 known-reference summaries are therefore unchanged baseline inventory, not new regressions, and the complete-browser
structural-parity gate passes.

The matching inventory includes `2827056.stp` with both cards rendered and 355 compared faces with zero face-level geometry, boundary,
span, or unpaired-face mismatches. Its mesh, triangle, vertex, color, hierarchy, and millimeter-bounds metadata also match. The
representative chair torus remains mixed at 5 geometry, 8 boundary, and 4 span mismatches, while the representative bull B-spline model
remains mixed at 1 geometry and 1 span mismatch; those outcomes are identical in the completed base and final projections.

The local `output/playwright/task-8/screenshots/` directory holds captures of the completed gallery, `2827056.stp`, chair and bull.
A fixed transparent WebGL canvas can produce black blocks in Playwright screenshots. The
earlier AP203 capture (`f4a79b6df961:output/playwright/ap203-compare.png`)
shows the same capture artifact. Ordinary viewport captures show both `2827056.stp` cards cleanly with identical framing and metadata.

The ignored Chromium DevTools trace `output/playwright/task-8/trace/2827056-chromium-devtools.json.gz` records a separate post-measurement
single-model run captured through Playwright CLI and a browser-wide CDP `Tracing` session. The trace enables DevTools timeline, V8 execution,
high-resolution V8 CPU-profiler, and worker categories. It settled both `2827056.stp` cards in 2,177 ms with the exact 355-face parity summary
and no browser errors, and contains 128,386 trace events, 4 V8 CPU profiles, and 3 dedicated-worker profiles.

The hot mesh-worker profile contains 11,049 samples over 1,417,921 microseconds. `buildTriangleEdgeAdjacency` accounts for 28 samples (0.25%),
the one-time `collectRankedCrossingEdgeKeys` full-index candidate collection accounts for 5 samples (0.05%), and `orderedRecords` accounts for
2 samples (0.02%). `flipFirstEdgeCrossingConstraint`, which now consumes ranked candidates instead of rescanning the whole edge map, accounts
for 136 samples (1.23%). Local mutable-index maintenance is the dominant cluster: `#attachTriangle`, `replaceTriangles`,
`#capturePreviousRecord`, and indexed `get` total 4,553 samples (41.21%). The browser worker evidence therefore confirms that complete
adjacency rebuilds and whole-map crossing scans no longer dominate the constrained replay.

### Release verification

The release-facing package version is `0.0.29`. The lockfile's top-level and root-package version fields were aligned to `0.0.29` with no
dependency or generated lockfile changes.

Three final fresh Node processes produced:

| Run | Profiler elapsed | Wall time |       Maximum RSS |
| --- | ---------------: | --------: | ----------------: |
| 1   |         1,494 ms |    1.61 s | 203,390,976 bytes |
| 2   |         1,511 ms |    1.63 s | 200,294,400 bytes |
| 3   |         1,491 ms |    1.60 s | 191,463,424 bytes |

The final median wall time was 1.61 seconds, a 31.7x speedup over the 51.0-second baseline. Median profiler elapsed time was 1,494 ms and
peak maximum resident set size was 203,390,976 bytes. Every run retained the locked digest and the exact mesh, triangle, and vertex counts.

The final completed-browser acceptance artifacts supersede the earlier static revalidation. The base took `1,157,236 ms`; the three
largest-single-input-first runs took `557,400 ms`, `552,728 ms`, and `552,404 ms`. Their `552,728 ms` median passed the 2x target by
`25,890 ms`, and every run retained 108/108 ready cards with no failures or browser errors. The canonical base and all final projections
are byte-identical with SHA-256
`21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`. The required screenshots remain non-empty, the trace gzip validates,
and the trace capture still reports 2/2 ready cards with exact 355-face parity.

The final focused profiler/API, mutable-index plus exact-output, and scheduler/static gates passed 7/7, 13/13, and 28/28 tests. The broader
five-file meshing gate passed 21/22 tests; its sole failure was the documented untouched collapsed rational half-turn mismatch at 112
positions and 204 triangles instead of 115 and 210. `npm run test:src` passed the API, smoke, assembly/unit, toroidal-span, and
spherical-span coverage before reproducing the documented untouched face-8920 mismatch at 14 triangles and 16 vertices instead of 66 and
42; the redundant remainder was stopped without a final TAP summary. Known untouched SOT-23 and broader gallery parity debt also remains.
`npm test` reported the missing baseline WASM build and was stopped when it began repeating the same already-covered `src` workload. The
repository-wide acceptance criterion therefore remains unmet because of documented untouched suite debt; no test or production behavior
was changed to hide it.

## Acceptance Criteria

- **Pass:** Median `2827056.stp` Node import time is no more than 6.375 seconds, at least 8 times faster than the measured 51.0-second
  baseline.
- **Pass:** The complete AP203 gallery's `552,728 ms` final median is `2.0936807977884238x` faster than the fresh completed pre-change
  baseline.
- **Pass:** The `2827056.stp` full-output digest is unchanged.
- **Pass:** The complete base and all three final browser projections are byte-identical, so the gallery shows no new face, boundary,
  span, hierarchy, color, or unit differences.
- **Not met:** `npm run test:src` and `npm test` are not green because of documented untouched face-8920, collapsed half-turn,
  SOT/gallery debt, and the missing baseline WASM build.
- **Pass:** `package.json` contains the next patch version for the release-facing optimization.
- **Pass:** Production code contains no fixture-specific paths, names, labels, coordinates, or templates.
