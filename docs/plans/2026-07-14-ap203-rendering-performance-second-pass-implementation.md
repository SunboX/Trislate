# AP203 rendering performance follow-up

On July 14, 2026, incremental Delaunay edge legalization and queue deduplication reduced the
54-model gallery median from `552728 ms` to `222247 ms`. The [follow-up design](2026-07-14-ap203-rendering-performance-second-pass-design.md)
explains the edge selection rule. The [measured results](#measured-results) include raw timings,
output digests and the failures that remained in the source suite.

The steps below use the July module names and inputs. For a new run, start with the
[current legalizer](../../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs) and establish a fresh
baseline with the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests).

## Goal

Avoid rebuilding the full triangle adjacency map after every edge flip. Profile the changed legalizer, then optimize the remaining operation with the highest measured CPU cost. Keep the imported geometry and its ordering unchanged.

## Approach

Use `MutableTriangleEdgeIndex` and `RankedEdgeCandidateQueue` so each flip updates two triangle slots and revisits only affected edge records. Select the second optimization from a fresh profile and write a regression test for equivalence and work performed before changing the implementation.

The measurements use the JavaScript modules in `src/`, the Node test runner, browser and Node CPU profiles and paired STEP renderings.

## Global Constraints

- Work directly on the current `main` checkout; do not create branches or worktrees, even if the checkout becomes dirty.
- Preserve exact triangle arrays, triangle-order payloads, mesh counts, hierarchy, colors, units, serialized importer output, and the lowest-ranked illegal-edge selection rule.
- Do not change geometric tolerances, Delaunay predicates, insertion order, worker counts, or fixture-specific behavior in pass one.
- Add JSDoc for every new function and method; use 4-space indentation, single quotes, no semicolons, and no trailing commas.
- Run `npm run test:src` for every `src/` change and report the repository's known pre-existing failures separately from regressions.
- The second pass starts only after pass-one profiling identifies its dominant call path.

## Original commands

The July commands used the gallery layout from that run. To inspect the two import profiles, the timed
import and the regression command, read the plan preserved at the [archive revision](evidence/README.md#retired-step-inputs-and-tests).
This prints the original command blocks without running them.

```sh
git cat-file blob 1bc137f92f039fcedfa092c694bde5ef236275cf | sed -n -e '43,45p' -e '51,54p' -e '243,245p' -e '263,266p'
```

## Implementation steps

### Task 1: Capture the pre-change affected-model baseline

**Files:**

- Read: `tools/profile-src-import.mjs`
- Read: archived `rear.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/rear.stp`)
- Create by runtime only: `.profiles/ap203-pass1-before/*.cpuprofile`

**Interfaces:**

- Consumes: `profileSrcImport(filePath)` and the full-result SHA-256 digest emitted by the existing CLI.
- Produces: three elapsed measurements, their median, one stable digest, and a CPU profile proving that Lawson legalization is at least 30% of active mesh CPU for the selected model.

- [x] **Step 1: Run three fresh baseline imports**

Time three imports of `rear.stp` with `tools/profile-src-import.mjs`, starting a fresh Node process for each run.

Expected: three successful JSON summaries with identical digests and non-zero geometry counts. Record all elapsed values and the median before editing production code.

- [x] **Step 2: Capture and inspect a focused CPU profile**

Repeat the import with Node's `--cpu-prof` option and save the profile in `.profiles/ap203-pass1-before/`.

Expected: a `.cpuprofile` file whose samples attribute at least 30% of active mesh CPU to `legalizeConstrainedDelaunayEdgesWithOrder`, `buildTriangleEdgeAdjacency`, or their descendants. If `rear.stp` does not reproduce that threshold, repeat these exact commands for the next long-running model visible in the supplied gallery trace and use the first reproducing model for all later medians.

### Task 2: Lock deterministic incremental legalization with failing tests

**Files:**

- Create: `test/src/mesh/constrained-delaunay-legalization.test.mjs`
- Read: `src/mesh/sampler/bspline/polygons/boundary-triangles.mjs`
- Read: `src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs`

**Interfaces:**

- Consumes: `legalizeConstrainedDelaunayEdgesWithOrder`, `buildTriangleEdgeAdjacency`, `resolveOppositeTriangleVertex`, and `shouldFlipUnconstrainedDiagonal`.
- Produces: a test-owned rebuild-and-rescan reference legalizer plus a structural regression that forbids rebuilding adjacency inside the production legalizer loop.

- [x] **Step 1: Add the test-owned reference implementation and equivalence cases**

Create a test module that imports the production predicates and defines the former algorithm as test-only reference code:

```js
function legalizeByRebuildingAdjacency(positions, triangles, triangleOrders, constrainedEdges) {
    const stabilizedTriangles = triangles.map((triangle) => triangle.slice())
    const maxIterations = Math.max(stabilizedTriangles.length * Math.max(positions.length, 1) * 4, 1)

    for (let iteration = 0; iteration < maxIterations; iteration += 1) {
        let flipped = false
        for (const [key, entries] of buildTriangleEdgeAdjacency(stabilizedTriangles)) {
            if (constrainedEdges.has(key) || entries.length !== 2) {
                continue
            }
            const [firstSharedIndex, secondSharedIndex] = key.split(',').map(Number)
            const firstTriangleIndex = entries[0].triangleIndex
            const secondTriangleIndex = entries[1].triangleIndex
            const firstOppositeIndex = resolveOppositeTriangleVertex(
                stabilizedTriangles[firstTriangleIndex],
                firstSharedIndex,
                secondSharedIndex
            )
            const secondOppositeIndex = resolveOppositeTriangleVertex(
                stabilizedTriangles[secondTriangleIndex],
                firstSharedIndex,
                secondSharedIndex
            )
            if (
                !shouldFlipUnconstrainedDiagonal(
                    positions[firstSharedIndex],
                    positions[secondSharedIndex],
                    positions[firstOppositeIndex],
                    positions[secondOppositeIndex]
                )
            ) {
                continue
            }
            stabilizedTriangles[firstTriangleIndex] = [firstOppositeIndex, firstSharedIndex, secondOppositeIndex]
            stabilizedTriangles[secondTriangleIndex] = [firstOppositeIndex, secondOppositeIndex, secondSharedIndex]
            flipped = true
            break
        }
        if (!flipped) {
            break
        }
    }

    return { triangles: stabilizedTriangles, triangleOrders: triangleOrders.slice() }
}
```

Compare exact triangles and order arrays for a no-flip quadrilateral, a one-flip quadrilateral, a two-cell/multiple-flip lattice, a constrained diagonal, boundary records, and a non-manifold shared edge.

- [x] **Step 2: Add the structural performance regression**

Read the cleanup module source, isolate the source text from `export function legalizeConstrainedDelaunayEdgesWithOrder` through `export function shouldFlipUnconstrainedDiagonal`, and assert:

```js
assert.match(legalizerSource, /new MutableTriangleEdgeIndex\s*\(/)
assert.match(legalizerSource, /new RankedEdgeCandidateQueue\s*\(/)
assert.doesNotMatch(legalizerSource, /buildTriangleEdgeAdjacency\s*\(/)
```

This is intentionally a structural performance guard: observable parity cases alone already pass with the quadratic implementation.

- [x] **Step 3: Run the focused test and verify RED**

```bash
node --test test/src/mesh/constrained-delaunay-legalization.test.mjs
```

Expected: equivalence cases pass, while the structural regression fails because the current legalizer rebuilds adjacency and does not construct the mutable index/queue.

### Task 3: Implement incremental deterministic legalization

**Files:**

- Modify: `src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs:1-40,287-350`
- Modify: `src/mesh/sampler/bspline/polygons/boundary-triangles.mjs:828-830`
- Test: `test/src/mesh/constrained-delaunay-legalization.test.mjs`

**Interfaces:**

- Consumes: `MutableTriangleEdgeIndex`, `RankedEdgeCandidateQueue`, edge record fields `{key, firstIndex, secondIndex, entries, rank, version}`, and `replaceTriangles(replacements): Set<string>`.
- Produces: unchanged `legalizeConstrainedDelaunayEdgesWithOrder(...)` output and explicit constant-time opposite-vertex lookup.

- [x] **Step 1: Import the mutable index and ranked queue**

Add:

```js
import { MutableTriangleEdgeIndex, RankedEdgeCandidateQueue } from '../mutable-triangle-edge-index.mjs'
```

- [x] **Step 2: Replace rebuild-and-rescan with one live index and queue**

Use this state transition in `legalizeConstrainedDelaunayEdgesWithOrder`:

```js
const stabilizedTriangles = triangles.map((triangle) => triangle.slice())
const stabilizedTriangleOrders = triangleOrders.slice()
const edgeIndex = new MutableTriangleEdgeIndex(stabilizedTriangles)
const candidateQueue = new RankedEdgeCandidateQueue()
const pendingSnapshots = new Set()
const maxIterations = Math.max(stabilizedTriangles.length * Math.max(positions.length, 1) * 4, 1)

const enqueueCandidate = (record) => {
    const snapshotKey = `${record.key}:${record.rank}:${record.version}`
    if (!pendingSnapshots.has(snapshotKey)) {
        pendingSnapshots.add(snapshotKey)
        candidateQueue.push(record)
    }
}

for (const record of edgeIndex.orderedRecords()) {
    enqueueCandidate(record)
}
```

For each shifted live record, delete its snapshot marker, retain the existing constraint/cardinality/predicate checks, flip the same two triangle slots through `edgeIndex.replaceTriangles`, and enqueue every live record named by the returned affected-key set. Stop when no live candidate remains or the existing flip safety bound is reached. Keep `triangleOrders` unchanged.

- [x] **Step 3: Replace callback-based opposite lookup**

Implement the same result with explicit comparisons:

```js
export function resolveOppositeTriangleVertex(triangle, firstSharedIndex, secondSharedIndex) {
    if (triangle[0] !== firstSharedIndex && triangle[0] !== secondSharedIndex) {
        return triangle[0]
    }
    if (triangle[1] !== firstSharedIndex && triangle[1] !== secondSharedIndex) {
        return triangle[1]
    }
    if (triangle[2] !== firstSharedIndex && triangle[2] !== secondSharedIndex) {
        return triangle[2]
    }
    return undefined
}
```

- [x] **Step 4: Run focused tests and verify GREEN**

```bash
node --test test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs test/src/mesh/planar-holed-delaunay-performance.test.mjs
```

Expected: all tests pass with exact triangle/order equality and the structural performance guard green.

- [x] **Step 5: Commit the incremental legalizer and its regression tests together.**

### Task 4: Verify and profile pass one

**Files:**

- Verify: `test/src/mesh/planar-holed-delaunay-performance.test.mjs`
- Verify: archived AP203 comparison (`79b3499ecd01:test/src/compat/steptools-ap203-rear-parity.test.mjs`)
- Create by runtime only: `.profiles/ap203-pass1-after/*.cpuprofile`
- Modify after measurement: this plan's `Measured Results` section

**Interfaces:**

- Consumes: the selected affected model and digest from Task 1.
- Produces: focused/full test evidence, three post-pass-one times, a median speedup, stable digest, and the next dominant call path.

- [x] **Step 1: Run focused parity and compatibility tests**

Run the three focused suites from Task 3 together with the archived AP203 comparison.

All focused tests must pass. The [earlier AP203 baseline](2026-07-14-ap203-rendering-performance-design.md)
for `2827056.stp` has digest `1d59b214c94c80d105dc400e2b19554a29af83ae31a362e4449ad572ab6b57af`.
The [baseline for this run](#pass-one-baseline) uses `rear.stp` and has its own digest.

- [x] **Step 2: Run the repository-owned src suite**

```bash
npm run test:src
```

Expected: no new failure beyond the documented face-8920, collapsed-half-turn, and SOT/gallery debt.

- [x] **Step 3: Remeasure the affected model three times**

Run the Task 1 profiler command in three fresh processes. Expected: identical digest and a median at least 30% below baseline.

- [x] **Step 4: Capture the post-pass-one profile**

Repeat the Task 1 profile with the same input and save it in `.profiles/ap203-pass1-after/`.

Expected: full adjacency rebuilding plus legalizer map rescanning is below 5% active mesh CPU. Rank remaining self-time/call-tree totals and select exactly one generic second-pass path.

### Task 5: Execute the evidence-selected second optimization pass

**Files:**

- Modify: exactly one production subsystem named by Task 4's profile.
- Create or modify: one focused test module adjacent to that subsystem.
- Modify after selection: this plan, replacing the decision record below with measured function names and exact test/production paths before production edits.

**Interfaces:**

- Consumes: the top remaining active-CPU call tree from Task 4 and the unchanged digest/parity projections.
- Produces: one generic structural optimization with a failing regression observed first and exact output equivalence afterward.

- [x] **Step 1: Record the evidence and choose one path**

Use this deterministic decision order:

1. If containing-triangle lookup plus its triangle-position allocations is the largest remaining generic call tree, preserve first-containing-triangle order while eliminating repeated per-triangle temporary arrays.
2. Otherwise, if repeated B-spline basis/surface evaluation is largest, cache only values keyed by the complete immutable surface/parameter inputs used by the existing evaluator.
3. Otherwise, change worker scheduling only if the trace proves queued independent jobs, idle CPU, and memory headroom.
4. Otherwise, name the actual largest generic path and document why the same-output transformation is safe.

Before editing production code, add the exact selected function names, paths, baseline CPU share, and intended invariant to `## Measured Results` below.

- [x] **Step 2: Write and run a focused failing regression**

The regression must compare the optimized public function against a test-owned reference preserving the previous selection/evaluation order and must include an observable work bound (allocation count, evaluation count, lookup count, or structural source guard) tied directly to the selected hotspot.

Run its exact `node --test test/src/...` path and confirm the parity assertions pass while the work-bound assertion fails for the expected pre-optimization reason.

- [x] **Step 3: Implement the minimum generic optimization**

Modify only the selected subsystem. Do not change predicates, tolerances, output ordering, worker counts unless scheduling was selected, or any fixture-specific rule.

- [x] **Step 4: Verify GREEN and commit pass two**

Run the focused second-pass test, all pass-one focused tests and `npm run test:src`.
Check for new failures before committing the queue change and its regression test.

### Task 6: Final browser and repository verification

**Files:**

- Verify the paired browser renderings.
- Verify: archived AP203 inputs (`79b3499ecd01:test/testfiles/steptools-ap203`)
- Modify: this plan's `Measured Results` section

**Interfaces:**

- Consumes: both committed passes.
- Produces: final three-run medians, exact digests/projections, 108/108 completion count, browser error count, and test results.

- [x] **Step 1: Run final focused and full `src` suites**

```bash
node --test test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs test/src/mesh/planar-holed-delaunay-performance.test.mjs
npm run test:src
```

The focused tests should pass. Compare the complete suite with the baseline, including the fixed-timeout `rear.stp` check. Record any new failures separately.

- [x] **Step 2: Measure the affected model after pass two**

Run three fresh profiler processes, verify identical full-result digests, and compute speedups against baseline and pass one.

- [x] **Step 3: Measure the complete compare gallery three times**

Three fresh pages loaded the archived AP203 gallery (`79b3499ecd01:test/testfiles/steptools-ap203`). Each run recorded elapsed time when all 108 cards were ready. The digest comparison excluded render times.

Expected: 108/108 cards in every run, identical structural projections, zero new page/console errors, and a three-run median no greater than `368485 ms`.

- [x] **Step 4: Record exact measured results**

Append raw timings, medians, CPU shares, digests, test counts, known failures, and achieved speedups below. Report measured results even if a target is missed.

## Measured Results

### Pass-one baseline

- Selected affected model: archived `rear.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/rear.stp`).
- Fresh elapsed times: `266520 ms`, `264814 ms`, and `266456 ms`; median `266456 ms`.
- Every run: digest `f1b578cd56539e9b22ff20bd8818e92485ab6bd9c985cdfbba0e02934425f269`, 40 meshes, 86,561 triangles, and 72,383 vertices.
- Focused pre-change profile elapsed `271465 ms`. `legalizeConstrainedDelaunayEdgesWithOrder` used `58.169 s` self-time and `buildTriangleEdgeAdjacency` used `53.969 s`, for `112.138 s` combined self-time.

### Pass-one result

- Focused RED: reference-equivalence cases passed and the mutable-index structural guard failed for the expected full-adjacency-rebuild reason.
- Focused GREEN: 15/15 legalization, mutable-index, and locked AP203 digest checks passed.
- Fresh elapsed times: `183037 ms`, `187589 ms`, and `182820 ms`; median `183037 ms`.
- Measured improvement: `31.31%` lower median, or `1.456x` faster.
- Every run retained the baseline digest and exact mesh, triangle, and vertex counts.
- `npm run test:src`: 646 tests, 530 pass, 102 existing parity/debt failures, 9 skipped, 5 TODO, duration `3241817 ms`. The new legalizer tests passed and the observed failure families remained the known face-8920, complex/collapsed B-spline, SOT/gallery, AP203 timeout/topology, and repository line-count debt.

### Pass-two selection

- Post-pass-one profile: `193.971 s` sampled CPU and the exact baseline digest.
- New dominant path: `enqueueLegalizationCandidate` used `61.030 s` self-time across optimized code instances, `31.46%` of sampled CPU.
- Cause: every affected candidate allocates a composite `` `${record.key}:${record.rank}:${record.version}` `` string for pending-snapshot de-duplication.
- Selected change: move unique-pending tracking into `RankedEdgeCandidateQueue` as node-identity bookkeeping, so the already-required heap node is also the pending snapshot and no composite key is allocated.
- Preserved invariant: the queue still validates key, rank, and version lazily and returns the same lowest-ranked live record; this changes bookkeeping only, not legalizer candidates or geometry.

### Pass-two result

- Focused RED: `pushUnique` was absent and the production structural guard still found the composite pending-snapshot helpers.
- Focused GREEN: 16/16 legalization, mutable-index, planar-holed performance, and locked AP203 digest checks passed.
- Fresh elapsed times: `116165 ms`, `116510 ms`, and `118076 ms`; median `116510 ms`.
- Measured improvement: another `36.35%` lower median than pass one and `56.27%` lower than the original baseline, or `2.287x` faster overall.
- Every run retained digest `f1b578cd56539e9b22ff20bd8818e92485ab6bd9c985cdfbba0e02934425f269`, 40 meshes, 86,561 triangles, and 72,383 vertices.
- Final profile elapsed `122019 ms` with `122.160 s` sampled CPU. `RankedEdgeCandidateQueue.pushUnique` used `3.939 s` (`3.22%`), down `93.5%` from the prior `61.030 s` composite-snapshot bookkeeping hotspot.
- The legalizer used `1.901 s` (`1.56%`). Cached B-spline basis evaluation took `19.839 s` (`16.24%`), garbage collection took `16.705 s` (`13.67%`), B-spline surface axis resolution took `12.122 s` (`9.92%`) and surface point evaluation took `11.696 s` (`9.57%`).
- Pass-two `npm run test:src`: 647 tests, 531 pass, 102 existing parity/debt failures, 9 skipped, 5 TODO, duration `3132919.776 ms`. The additional pass is the new queue regression; the failure count and known failure families are unchanged from pass one.

### Final browser gallery result

- Fresh complete-gallery times: `222987 ms`, `222247 ms`, and `221477 ms`; sorted median `222247 ms`.
- Every run completed 54 models and 108/108 ready cards with zero page or console errors and the unchanged 34 match / 15 mixed / 5 known-reference summary inventory.
- Every canonical structural projection retained the pre-change SHA-256 `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` after excluding only volatile `Total render time` rows.
- The final median is `59.79%` lower, or `2.487x` faster, than the prior optimized `552728 ms` median. It is `80.80%` lower, or `5.207x` faster, than the original `1157236 ms` baseline and passes the `368485 ms` target by `146238 ms`.
- All 16 focused checks passed. Each pass included `npm run test:src`. The two changes were internal to the legalizer and its queue, so verification stopped after the source suite and browser runs. The consolidated suite was not rerun.
