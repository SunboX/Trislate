# AP203 Rendering Performance Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

This plan implements the [initial design](2026-07-14-ap203-rendering-performance-design.md). The [follow-up](2026-07-14-ap203-rendering-performance-second-pass-implementation.md) covers incremental edge legalization.

**Goal:** Make the AP203 compare gallery dramatically faster while preserving the exact current importer output and all existing rendering and test behavior.

**Architecture:** Pass one replaces repeated full triangle-adjacency rebuilds and rescans with a deterministic mutable edge index plus a versioned rank queue. Pass two submits all compare-model jobs immediately while the existing importer worker pools remain the concurrency boundary. The ordered eligibility predicates, cavity recovery, DOM order, and card-local failure handling remain authoritative.

**Tech Stack:** JavaScript ES modules, Node.js test runner, browser Web Workers, Three.js compare example, Playwright CLI, SHA-256 output parity.

## Global Constraints

- Keep the implementation generic. Production code must not inspect fixture paths, file names, model names, labels, or fixture-specific coordinates.
- Preserve the existing constrained-edge choice order exactly. The reference order is `Map` insertion order from `buildTriangleEdgeAdjacency`, equivalent to ascending `triangleIndex * 3 + edgeIndex` for each edge's first incident slot.
- Preserve tessellation tolerances, samples, mesh order, vertex order, triangle order, metadata, fallback behavior, and worker-count limits.
- Add JSDoc for every new function and method.
- Format with 4-space indentation, single quotes, no semicolons, no trailing commas, and 140-column lines.
- Follow test-driven development: write the focused failing test, observe the expected failure, implement the minimum production change, rerun the test, then run the relevant suite.
- Keep the locked untouched-import baseline for `2827056.stp`: SHA-256 `1d59b214c94c80d105dc400e2b19554a29af83ae31a362e4449ad572ab6b57af`, 1 mesh, 17,318 triangles, and 16,618 vertices.
- Use the repository profiling command in fresh Node processes. The pass-one target is a median no greater than 6.375 seconds against the measured 51.0-second baseline.

---

## Browser baseline

**Files:**

- No production changes
- Create artifacts only under: `output/playwright/`

- [ ] **Step 1: Record the starting revision and local changes**

The original design was recorded at `7b6cbc5`. For a new run, record the current revision and local changes, install dependencies and use the current checkout.

- [ ] **Step 2: Run the untouched repository baseline**

Run:

```bash
npm test
```

Expected: PASS. If it fails before implementation, stop and report the exact pre-existing failures.

- [ ] **Step 3: Prepare the unmodified browser baseline**

Use the same model manifest, inputs and browser settings for both revisions.

- [ ] **Step 4: Measure three untouched full-gallery runs**

The original procedure used a fresh browser context for each visit to the archived gallery (`79b3499ecd01:test/testfiles/steptools-ap203`).

Measure navigation start until the page status reaches `Processed 108 of 108 cards`. Record all three raw times, the median, ready count, failure count, and console errors in a temporary note under `output/playwright/`. Keep the browser and machine configuration identical for the post-change measurement.

- [ ] **Step 5: Capture untouched representative screenshots**

Save baseline screenshots under `output/playwright/` for the full page and the `2827056.stp` cards so post-change rendering can be compared against the same page state.

---

## Task 1: Lock Full-Result Parity in the Profiling Harness

**Files:**

- Modify: `tools/profile-src-import.mjs`
- Create: `test/src/tools/profile-src-import.test.mjs`

- [ ] **Step 1: Write a failing digest-helper test**

Create `test/src/tools/profile-src-import.test.mjs` with a small synthetic import result. Import `createImportResultDigest` and assert both determinism and sensitivity to mesh-array changes:

```js
import test from 'node:test'
import assert from 'node:assert/strict'

import { createImportResultDigest } from '../../../tools/profile-src-import.mjs'

test('import result digest covers the complete serialized payload', () => {
    const result = {
        success: true,
        meshes: [
            {
                attributes: {
                    position: {
                        array: [0, 0, 0, 1, 0, 0, 0, 1, 0]
                    }
                },
                index: {
                    array: [0, 1, 2]
                }
            }
        ],
        root: {
            name: 'synthetic'
        }
    }

    const digest = createImportResultDigest(result)
    assert.equal(digest, createImportResultDigest(structuredClone(result)))

    result.meshes[0].index.array[2] = 1
    assert.notEqual(createImportResultDigest(result), digest)
})
```

- [ ] **Step 2: Run the test and verify the missing-export failure**

Run:

```bash
node --test test/src/tools/profile-src-import.test.mjs
```

Expected: FAIL because `createImportResultDigest` is not exported.

- [ ] **Step 3: Add the digest helper and include it in profiling summaries**

At the top of `tools/profile-src-import.mjs`, add:

```js
import { createHash } from 'node:crypto'
```

Add the helper before `profileSrcImport`:

```js
/**
 * Creates a stable digest over the complete JSON-serialized importer result.
 *
 * @param {object} result Import result returned by `ReadStepFile`.
 * @returns {string} Lowercase SHA-256 digest.
 */
export function createImportResultDigest(result) {
    return createHash('sha256').update(JSON.stringify(result)).digest('hex')
}
```

Pass `digest: createImportResultDigest(result)` into `summarizeImportResult`, extend its option JSDoc, and add `digest: String(options.digest ?? '')` to the returned object. This lets every fresh profiler run verify timing and exact parity together.

- [ ] **Step 4: Run the focused test and untouched fixture profiler**

Original import measurement for `2827056.stp` and associated tests (`79b3499ecd01:docs/plans/2026-07-14-ap203-rendering-performance-implementation.md#L152`)

Expected: PASS, and the profiler reports the locked digest `1d59b214c94c80d105dc400e2b19554a29af83ae31a362e4449ad572ab6b57af`.

- [ ] **Step 5: Commit the parity harness**

```bash
git add tools/profile-src-import.mjs test/src/tools/profile-src-import.test.mjs
git commit -m "test: lock AP203 import output digest"
```

---

## Task 2: Build a Deterministic Mutable Triangle-Edge Index

**Files:**

- Create: `src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs`
- Create: `test/src/mesh/mutable-triangle-edge-index.test.mjs`
- Reference: `src/mesh/sampler/bspline/polygons/boundary-triangles.mjs`

- [ ] **Step 1: Write failing construction-equivalence tests**

In `test/src/mesh/mutable-triangle-edge-index.test.mjs`, import `buildTriangleEdgeAdjacency`, `edgeKey`, and the not-yet-created `MutableTriangleEdgeIndex`. Use a helper that normalizes the reference map to records with `key`, endpoint indexes, `entries`, and `rank`.

Cover:

```js
const triangles = [
    [0, 1, 2],
    [2, 1, 3],
    [2, 3, 4]
]
```

Assert that:

```js
assert.deepEqual(edgeIndex.orderedRecords().map(normalizeRecord), normalizeAdjacency(triangles))
assert.equal(edgeIndex.has(edgeKey(1, 2)), true)
assert.deepEqual(edgeIndex.get(edgeKey(1, 2)).entries, [
    { triangleIndex: 0, edgeIndex: 1 },
    { triangleIndex: 1, edgeIndex: 0 }
])
```

- [ ] **Step 2: Run the test and verify the missing-module failure**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: FAIL because the mutable index module does not exist.

- [ ] **Step 3: Implement initial index construction and reads**

Create `mutable-triangle-edge-index.mjs` and import `edgeKey`. Implement `MutableTriangleEdgeIndex` with private fields for the triangle array, record map, per-triangle slot keys, and a monotonic version counter.

Each live record has this shape:

```js
const edgeRecord = {
    key,
    firstIndex,
    secondIndex,
    entries: [{ triangleIndex, edgeIndex }],
    rank: triangleIndex * 3 + edgeIndex,
    version
}
```

Required public API:

```js
export class MutableTriangleEdgeIndex {
    constructor(triangles) {}
    get triangles() {}
    get(key) {}
    has(key) {}
    orderedRecords() {}
    replaceTriangles(replacements) {}
}
```

`orderedRecords()` must return records sorted by ascending `rank`. `entries` must stay sorted by the same slot rank. Parse canonical endpoints once while creating a record; later hot-loop code must not repeatedly split edge keys.

- [ ] **Step 4: Run the construction tests**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: construction and lookup tests PASS.

- [ ] **Step 5: Add failing incremental-flip equivalence tests**

Use two adjacent triangles, replace both through a legal diagonal flip, and compare the mutable index with a fresh reference rebuild. Repeat with a second replacement that deletes and later recreates an edge. Assert:

- every edge and incident slot equals a fresh `buildTriangleEdgeAdjacency` result;
- the returned affected-key set contains all removed and added local keys;
- untouched records keep their version;
- changed/deleted/recreated records receive a newer version;
- `edgeIndex.triangles` contains the replacements in their original array indexes.

- [ ] **Step 6: Run the incremental test and observe the expected failure**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: FAIL because `replaceTriangles` does not yet maintain the index.

- [ ] **Step 7: Implement local detach/replace/attach updates**

For every replacement:

1. Detach the old triangle's three ranked slots from their records.
2. Delete empty records, but never reuse an old record version.
3. Replace the triangle triplet in the owned triangle array.
4. Attach the new triangle's three slots.
5. Re-sort only affected records, recompute their first-slot rank, and assign a fresh monotonically increasing version when their incident slots changed.
6. Return a `Set<string>` containing every removed or added local edge key.

Do not rebuild or sort the full index inside `replaceTriangles`.

- [ ] **Step 8: Run focused index tests and formatting checks**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
npx prettier --check src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: PASS.

- [ ] **Step 9: Commit the mutable index**

```bash
git add src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs
git commit -m "feat: add mutable triangle edge index"
```

---

## Task 3: Add the Versioned Ranked Candidate Queue

**Files:**

- Modify: `src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs`
- Modify: `test/src/mesh/mutable-triangle-edge-index.test.mjs`

- [ ] **Step 1: Write failing queue-order and invalidation tests**

Import the not-yet-created `RankedEdgeCandidateQueue`. Push edge records out of order and assert `shift(edgeIndex)` returns them in ascending record rank.

Then:

1. Queue a record.
2. Change its incident triangle slots with `replaceTriangles`.
3. Queue its updated record.
4. Assert `shift(edgeIndex)` skips the stale entry and returns only the live version.
5. Delete an edge and assert its queued entry is skipped.

- [ ] **Step 2: Run the test and verify the missing-export failure**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: FAIL because `RankedEdgeCandidateQueue` is not exported.

- [ ] **Step 3: Implement a binary min-heap with lazy invalidation**

Add:

```js
export class RankedEdgeCandidateQueue {
    constructor() {}
    get size() {}
    push(record) {}
    shift(edgeIndex) {}
}
```

Queue nodes contain only `key`, `rank`, and `version`. Compare by `rank`; use `key` only as a deterministic defensive tie-breaker. `shift(edgeIndex)` repeatedly pops until the live record exists and its rank and version match the node. Do not perform `Array.prototype.sort` or `Array.prototype.shift` on the hot path.

- [ ] **Step 4: Run the complete index/queue test file**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: PASS.

- [ ] **Step 5: Commit the ranked queue**

```bash
git add src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs
git commit -m "feat: add ranked constrained-edge queue"
```

---

## Task 4: Integrate the Incremental Index into Constrained Planar Replay

**Files:**

- Modify: `src/mesh/sampler/planar/holed-delaunay.mjs`
- Create: `test/src/mesh/planar-holed-delaunay-performance.test.mjs`
- Modify: `test/src/mesh/mutable-triangle-edge-index.test.mjs`

- [ ] **Step 1: Add a focused baseline-selection equivalence test**

Export a narrow test helper from `planar-holed-delaunay.mjs` named `collectRankedCrossingEdgeKeys`. It accepts positions, an edge index, and target endpoints and returns the geometrically crossing edge keys in candidate rank order. This helper contains only the crossing prefilter, not flip eligibility.

In the index test file, build several small synthetic triangulations and compare its output with a reference loop over `buildTriangleEdgeAdjacency` using the same proper-intersection predicate. Add a local flip through `replaceTriangles`, refresh affected candidates, and assert the queue produces the same next live key as a fresh reference scan.

- [ ] **Step 2: Run the equivalence test and verify the missing-export failure**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: FAIL because the integration helper is not exported.

- [ ] **Step 3: Add the full-output AP203 regression test before changing the algorithm**

Create `test/src/mesh/planar-holed-delaunay-performance.test.mjs`:

Original digest test for the archived AP203 input (`79b3499ecd01:docs/plans/2026-07-14-ap203-rendering-performance-implementation.md#L397`)

- [ ] **Step 4: Run the AP203 test on untouched production code**

Run:

```bash
node --test test/src/mesh/planar-holed-delaunay-performance.test.mjs
```

Expected: PASS in approximately 51 seconds. This is a golden behavior lock, not a timing assertion.

- [ ] **Step 5: Thread one mutable replay state through the constraint functions**

Import `MutableTriangleEdgeIndex` and `RankedEdgeCandidateQueue`. Replace the copied triangle array with state created once:

```js
const replayState = {
    triangles: triangles.map((triangle) => triangle.slice()),
    edgeIndex: null
}
replayState.edgeIndex = new MutableTriangleEdgeIndex(replayState.triangles)
```

Change the private APIs to accept and return this state:

```js
function enforceConstrainedPlanarEdge(positions, replayState, firstIndex, secondIndex, constrainedEdges) {}
function retryMissingConstrainedPlanarEdges(positions, replayState, constraintEntries, constrainedEdges) {}
function flipFirstEdgeCrossingConstraint(positions, replayState, candidateQueue, firstIndex, secondIndex, constrainedEdges) {}
```

Return `replayState.triangles` from `enforceConstrainedPlanarLoopEdges`.

- [ ] **Step 6: Replace rebuild-and-rescan iterations with indexed candidates**

For each target constraint:

1. Return immediately if `replayState.edgeIndex.has(targetKey)`.
2. Create one `RankedEdgeCandidateQueue` and seed it from `collectRankedCrossingEdgeKeys`/ordered records.
3. Pop candidates in rank order and apply the unchanged locked-edge, two-adjacent-triangle, opposite-vertex, convexity, and locked-frontier predicates.
4. On a legal flip, call `replaceTriangles` for exactly the two triangle indexes.
5. Recheck only returned affected records for proper intersection with the same target segment and push their live versions.
6. Continue until the target exists or the existing maximum iteration count is reached.

An unchanged rejected candidate must not be repeatedly requeued. A candidate whose local adjacency changes is requeued by the affected-key refresh. Locked constraints only accumulate, so a candidate rejected as locked never becomes eligible later.

- [ ] **Step 7: Preserve cavity fallback and rebuild index only after array replacement**

Keep `recoverConstrainedPlanarEdgeByCavity` unchanged. When it returns a different triangle array, replace `replayState.triangles` and create a new `MutableTriangleEdgeIndex` over that array. If it returns the same array, keep the current index.

Change retry presence checks from a fresh `buildTriangleEdgeAdjacency` to `replayState.edgeIndex.has(entry.key)`. Do not remove the general reference adjacency function or alter other triangulation paths.

- [ ] **Step 8: Run focused correctness tests**

The commands use the generated half-turns. The recorded counts and failures below belong to the original replay suite (`79b3499ecd01:test/src/mesh/ap203-rational-complex-replay.test.mjs`).

```bash
node --test \
  test/src/mesh/mutable-triangle-edge-index.test.mjs \
  test/src/mesh/planar-holed-delaunay-performance.test.mjs \
  test/src/mesh/planar-mesher.test.mjs \
  test/src/mesh/structured-bspline-polygon-patches.test.mjs \
  test/src/mesh/rational-half-turn-replay.test.mjs
```

Expected: all PASS, including the exact locked digest.

- [ ] **Step 9: Run the complete `src` suite**

Run:

```bash
npm run test:src
```

Expected: PASS.

- [ ] **Step 10: Measure three fresh pass-one runs**

Run three times in separate processes:

Original import measurement for `2827056.stp` (`79b3499ecd01:docs/plans/2026-07-14-ap203-rendering-performance-implementation.md#L503`)

Record elapsed time, digest, and maximum resident set size. The median must be no greater than 6.375 seconds and all digests must equal the locked baseline.

- [ ] **Step 11: Commit pass one**

```bash
git add src/mesh/sampler/planar/holed-delaunay.mjs \
  test/src/mesh/mutable-triangle-edge-index.test.mjs \
  test/src/mesh/planar-holed-delaunay-performance.test.mjs
git commit -m "perf: index constrained planar edge flips"
```

---

## Task 5: Profile and Perform the Second Hot-Path Optimization Pass

**Files:**

- Modify only files identified by the post-pass-one profile
- Modify or create focused tests alongside any changed production module
- Update: `docs/plans/2026-07-14-ap203-rendering-performance-design.md`

- [ ] **Step 1: Capture a post-pass-one CPU profile**

Original CPU profile command for `2827056.stp` (`79b3499ecd01:docs/plans/2026-07-14-ap203-rendering-performance-implementation.md#L532`)

Inspect the generated profile with a Node-compatible processor or Chrome DevTools. Record the top self-time functions and compare them to the original trace hotspots.

- [ ] **Step 2: Decide from evidence whether another algorithmic change is necessary**

If the median is already at or below 6.375 seconds, keep the second pass limited to demonstrated low-risk allocation cleanup in the new index/queue code. If it misses the target, optimize only the new dominant measured hotspot. Likely bounded options are:

- cache numeric edge endpoints in records to remove hot `split(',').map(Number)` calls;
- avoid producing intermediate affected-record arrays;
- compact stale heap entries when stale nodes materially dominate live nodes;
- reuse short replacement descriptors without changing triangle arrays or order.

Do not change geometric predicates, iteration limits, fallback conditions, samples, tolerances, or output ordering.

- [ ] **Step 3: Add a failing focused test for the selected optimization invariant**

Before the implementation, add a test that locks the relevant behavior. Examples include endpoint identity across updates, heap compaction preserving rank order, or affected-record updates preserving all fresh-reference entries.

- [ ] **Step 4: Implement the smallest evidence-backed change**

Keep the change inside the measured hotspot and retain the same public/internal contracts established in Tasks 2–4.

- [ ] **Step 5: Re-run focused tests, `src`, and three fresh profiles**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs test/src/mesh/planar-holed-delaunay-performance.test.mjs
npm run test:src
```

Then repeat the three fresh `/usr/bin/time -l` profiler runs. Require the exact locked digest every time and report the median improvement relative to both the 51.0-second baseline and pass one.

- [ ] **Step 6: Record the measured pass-one and pass-two results in the design document**

Add a `## Measured Results` section with the three raw times, median, speedup, digest, peak memory, and remaining profile hotspot. Do not claim a target that the measurements do not meet.

- [ ] **Step 7: Commit the second hot-path pass**

```bash
git add src test/src docs/plans/2026-07-14-ap203-rendering-performance-design.md
git commit -m "perf: reduce constrained replay overhead"
```

---

## Task 6: Add Testable Gallery-Level Job Submission

- [ ] **Step 1: Write failing concurrent-submission tests**

Use deferred promises to check that submission starts every job before any job finishes.

```js
test('comparison jobs are all submitted before the first job settles', async () => {
    const releases = []
    const started = []
    const states = [{ id: 1 }, { id: 2 }, { id: 3 }]
    const runPromise = runComparisonJobs(states, async (state) => {
        started.push(state.id)
        await new Promise((resolve) => releases.push(resolve))
    })

    await Promise.resolve()
    assert.deepEqual(started, [1, 2, 3])
    releases.forEach((release) => release())
    await runPromise
})
```

Add a second test where one callback catches and records its own error; verify all states complete and the helper settles only after the final deferred job.

- [ ] **Step 2: Implement the scheduling helper**

```js
/**
 * Submits all comparison-state jobs and waits until every state has settled.
 *
 * Worker pools remain responsible for bounding importer concurrency.
 *
 * @param {object[]} comparisonStates Ordered comparison states.
 * @param {function(object): Promise<void>} loadComparisonState Loads one comparison state.
 * @returns {Promise<void>} Resolves after every comparison-state job resolves.
 */
export async function runComparisonJobs(comparisonStates, loadComparisonState) {
    await Promise.all(comparisonStates.map((comparisonState) => loadComparisonState(comparisonState)))
}
```

- [ ] **Step 3: Verify the scheduling tests**

Use the deferred jobs to verify submission order, completion and error isolation.

---

## Task 7: Pipeline models through bounded worker pools

Import `runComparisonJobs` beside `createCompareImportScheduler`. Replace only the sequential outer loop:

```js
await runComparisonJobs(comparisonStates, async (comparisonState) => {
    await Promise.all(
        comparisonState.cardStates.map(async (cardState) => {
            // Keep the existing card-local try/catch, result storage, counters,
            // comparison-summary update, page status, render request, and frame yield.
        })
    )
})
```

Do not move DOM creation, change importer pool counts, remove per-card error handling, or terminate the scheduler before `runComparisonJobs` settles. The single-model route naturally passes a one-element state array.

Verify the worker limit, error isolation and completion order. Run `npm run test:src` to check the importer.

---

## Task 8: Browser Benchmark and Rendering-Parity Check

**Files:**

- Create artifacts only under: `output/playwright/`
- Update: `docs/plans/2026-07-14-ap203-rendering-performance-design.md`

- [ ] **Step 1: Prepare the browser measurement**

Verify the bundle revision and reuse the baseline browser settings.

- [ ] **Step 2: Measure three full-gallery runs with Playwright CLI**

The post-change run used the same archived gallery (`79b3499ecd01:test/testfiles/steptools-ap203`).

For each fresh browser context, record navigation start and wait until the page status reaches `Processed 108 of 108 cards`. Record total elapsed time, ready count, failure count, and browser console errors. The post-change median must be at least 2 times faster than the fresh pre-change gallery baseline.

- [ ] **Step 3: Capture representative screenshots and parity counters**

Save screenshots under `output/playwright/` for:

- the full gallery status at 108/108;
- `2827056.stp` src and WASM cards;
- representative torus/B-spline models used by the existing AP203 comparison work.

Verify no new face geometry, boundary, face-span, unpaired-face, hierarchy, color, unit, or card-rendering mismatch appears.

- [ ] **Step 4: Capture a post-change performance trace**

Record a browser trace through the `2827056.stp` import and confirm full adjacency rebuilds and whole-map crossing scans no longer dominate. Store the trace outside Git unless the user explicitly requests it committed.

- [ ] **Step 5: Record gallery measurements**

Append the three raw full-gallery times, median, speedup, card counts, failures, and trace conclusion to the design document's `Measured Results` section.

---

## Task 9: Release Version, Full Verification, and Final Review

**Files:**

- Modify: `package.json`
- Modify lockfile only if the repository's package tooling updates it consistently
- Modify: `docs/plans/2026-07-14-ap203-rendering-performance-design.md`

- [ ] **Step 1: Bump the release-facing patch version**

Change `package.json` from `0.0.28` to `0.0.29`. Update the matching lockfile version only if present and maintained by the repository.

- [ ] **Step 2: Run format and diff checks**

Run:

```bash
npx prettier --check \
  src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs \
  src/mesh/sampler/planar/holed-delaunay.mjs \
  tools/profile-src-import.mjs \
  test/src/mesh/mutable-triangle-edge-index.test.mjs \
  test/src/mesh/planar-holed-delaunay-performance.test.mjs
git diff --check
```

- [ ] **Step 3: Run all repository-owned tests**

Run:

```bash
npm run test:src
npm test
```

Expected: PASS with no skipped regression introduced by this change.

- [ ] **Step 4: Repeat the exact-output and timing gate after all changes**

Run three fresh profiler processes again. Confirm every digest is exactly:

```text
1d59b214c94c80d105dc400e2b19554a29af83ae31a362e4449ad572ab6b57af
```

Report the raw times, median, speedup, and memory. Recheck the full browser gallery after the version change.

- [ ] **Step 5: Review the final diff for universal behavior**

Run:

```bash
git diff --stat 7b6cbc5..HEAD
git diff 7b6cbc5..HEAD -- src tools test/src package.json docs/plans
rg -n "2827056|steptools-ap203" src tools
```

The final `rg` must show no fixture-specific production optimization. The fixture name may appear only in tests, profiling commands, documentation, or manifest data that predates this change.

- [ ] **Step 6: Commit release metadata and measured results**

```bash
git add package.json package-lock.json docs/plans/2026-07-14-ap203-rendering-performance-design.md
git commit -m "chore: release AP203 rendering performance improvements"
```

- [ ] **Step 7: Perform final completion review**

Review the implementation against the acceptance criteria. Resolve high and medium severity findings, rerun affected checks and record the results.

## Final Measured Acceptance Evidence

The completed browser evidence was captured after the implementation and review checklist above; these notes record outcomes without
rewriting the historical task steps:

- `output/playwright/final-evidence/baseline-complete.json` at revision `db44d91` completed 54 models and 108/108 ready cards in
  `1,157,236 ms`, from `2026-07-14T16:05:13.376Z` through `2026-07-14T16:24:30.612Z`, with zero page or console errors.
- Reviewed head `ad94ee2` completed in `582,433 ms`, a `1.9868997807x` speedup and `49.670335%` reduction. Its `3,815 ms` miss against the
  exact 2x threshold motivated a generic largest-single-input-first FIFO seed. A full descending size sort was rejected because captured
  per-card completion times reconstructed to a worse makespan.
- Largest-first revision `3af438498d2f009b6e38c5e6f8e6a579f92f6954` produced these final full-gallery runs:
    - `head-largest-first-complete.json`: `557,400 ms`, from `2026-07-14T16:46:44.967Z` through `2026-07-14T16:56:02.367Z`;
    - `head-largest-first-run2.json`: `552,728 ms`, from `2026-07-14T17:02:07.068Z` through `2026-07-14T17:11:19.796Z`;
    - `head-largest-first-run3.json`: `552,404 ms`, from `2026-07-14T17:12:07.584Z` through `2026-07-14T17:21:19.988Z`.
- Sorted final times are `552,404 ms`, `552,728 ms`, and `557,400 ms`, so the median is `552,728 ms`. Against the baseline, the median is
  a `2.0936807977884238x` speedup and `52.23722732441784%` reduction. The exact 2x threshold is `578,618 ms`, so the median passes by
  `25,890 ms`.
- Base and all three final runs report 54 models, 108/108 ready cards, 34 match / 15 mixed / 5 reference-issue summaries, and zero page or
  console errors.
- Their canonical structural projections exclude only `Total render time` and all have identical SHA-256
  `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`; byte comparison returned `cmp` exit `0`.

The complete-browser median 2x and structural-parity gates pass. The repository-wide script criterion does not: known untouched
face-8920, collapsed half-turn, SOT/gallery parity debt, and the missing baseline WASM build remain explicit exceptions, so neither
`npm run test:src` nor `npm test` is claimed green.
