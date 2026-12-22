# AP203 Trace Follow-up Rendering Performance Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

See the [design for the AP203 trace follow-up](2026-07-15-ap203-trace-follow-up-rendering-performance-design.md).

**Goal:** Reduce the complete AP203 compare-gallery median by at least another 10% while preserving exact importer and browser comparison output.

**Architecture:** Retain three independently measurable changes: a two-level occupied-rank bitmap for deterministic edge scheduling, exact-arithmetic common-degree B-spline fast paths plus same-span cache locality, and an opt-in caller-participating lane for already-background browser imports. Develop each stage RED-GREEN and remove it if representative complete-import timings do not improve.

**Tech Stack:** JavaScript ESM, Node.js test runner, browser module workers, V8 CPU profiles, Playwright/browser compare page.

## Global Constraints

- Work directly on the current `main` checkout; do not create branches or worktrees even when dirty.
- Preserve exact payloads, mesh and triangle order, tolerances, rendering behavior, and tests.
- Production logic must not inspect model names, fixture paths, project labels, or fixture-derived coordinates.
- Add JSDoc for every new function and method; follow the repository Prettier style.
- Run `npm run test:src` after `src/` changes.
- Full-gallery baseline: `125.990 s`; required median: at most `113.391 s`; stretch: at most `107.092 s`.
- Retain current digests for `moon_buggy.stp`, `piston.stp`, `mycami2.stp`, and `nasty_cheese.stp`; lock `ph4m3-st.stp` and `st203-bapl.stp` before production edits.

---

### Task 1: Lock The Follow-up Baseline

**Files:**

- Modify: `docs/plans/2026-07-15-ap203-trace-follow-up-rendering-performance-implementation.md`

**Interfaces:**

- Consumes: `tools/benchmark-src-hotpaths.mjs` and `tools/profile-src-import.mjs`.
- Produces: raw timing and digest records used by later retention gates.

- [x] **Step 1: Run three deterministic baselines**

```bash
for run in 1 2 3; do node tools/benchmark-src-hotpaths.mjs --iterations=5; done
```

Expected: three successful JSON records with identical checksums.

- [x] **Step 2: Lock the newly targeted model digests**

Original import measurement for `ph4m3-st.stp`, `st203-bapl.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-trace-follow-up-rendering-performance-implementation.md#L44`)

Expected: both imports report `success: true`. Record digest, elapsed time, mesh count, triangle count, and vertex count.

- [x] **Step 3: Append the raw baseline evidence and commit**

```bash
git add docs/plans/2026-07-15-ap203-trace-follow-up-rendering-performance-implementation.md
git commit -m "docs: record trace follow-up performance baseline"
```

#### Baseline Results

The deterministic benchmark produced:

| Run |  Legalization |      B-spline | Legalization checksum |    B-spline checksum |
| --: | ------------: | ------------: | --------------------: | -------------------: |
|   1 | `1.476542 ms` | `4.202733 ms` |             `5289185` | `229792.27014839376` |
|   2 | `1.584967 ms` | `4.184667 ms` |             `5289185` | `229792.27014839376` |
|   3 | `1.654717 ms` | `4.234850 ms` |             `5289185` | `229792.27014839376` |

The medians are `1.584967 ms` legalization and `4.202733 ms` B-spline.

`ph4m3-st.stp` completed in `25.317 s` with digest
`dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d`, 1 mesh, 4,248 triangles, and 2,572 vertices.

Three isolated `st203-bapl.stp` attempts, including one with a 1 GiB V8 heap limit, terminated the command session after 26-28 seconds
without emitting the profiler's JSON record or a catchable JavaScript error. Its exactness gate therefore remains the repository-owned
`st203-bapl` tests plus the final browser result digest; no production decision will be tuned toward that fixture.

---

### Task 2: Skip Sparse Edge Ranks With Occupancy Words

**Files:**

- Modify: `test/src/mesh/indexed-edge-candidate-queue.test.mjs`
- Modify: `src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs`

**Interfaces:**

- Consumes: integer `record.rank` values and the current `DenseRankEdgeCandidateQueue` API.
- Produces: unchanged `size`, `upsert(record)`, `remove(edgeId)`, and `shift(edgeIndex)` behavior backed by `#occupiedWords` and `#occupiedWordSummaries`.

- [x] **Step 1: Write sparse-rank and source-structure tests**

Add a test that enqueues ranks `1`, `1_000_003`, and `4_000_031`, moves the first record to `2_000_017`, removes the middle record, and requires shifts at `2_000_017` and `4_000_031`. Add a source test:

```js
assert.match(source, /#occupiedWords/)
assert.match(source, /#occupiedWordSummaries/)
assert.match(source, /#findNextOccupiedRank\s*\(/)
assert.doesNotMatch(source, /while\s*\(this\.#edgeIdsByRank\[rank\]\s*===\s*undefined\)/)
```

- [x] **Step 2: Verify RED**

```bash
node --test test/src/mesh/indexed-edge-candidate-queue.test.mjs
```

Expected: the source test fails because occupied-rank words do not exist.

- [x] **Step 3: Add two-level occupied-rank indexing**

Initialize `#occupiedWords` and `#occupiedWordSummaries`. Add JSDoc-documented `#markRankOccupied(rank)`, `#clearRankOccupied(rank)`, and `#findNextOccupiedRank(minimumRank)` methods using 32 ranks per base word and 32 base words per summary word. Locate the least significant candidate bit with:

```js
const bitOffset = 31 - Math.clz32(candidates & -candidates)
```

Mark/clear occupancy exactly once on insert, movement, displacement, remove, and shift. Replace the linear rank loop with:

```js
const rank = this.#findNextOccupiedRank(this.#minimumRank)
```

- [x] **Step 4: Verify GREEN**

```bash
node --test test/src/mesh/indexed-edge-candidate-queue.test.mjs test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs
```

- [x] **Step 5: Measure and retain only a representative win**

Run three hot-path benchmarks and three exact `ph4m3-st.stp` imports. Require an unchanged digest and a repeatable model-median reduction; otherwise revert this task.

- [x] **Step 6: Format and commit**

```bash
npx prettier --write src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs test/src/mesh/indexed-edge-candidate-queue.test.mjs
git diff --check
git add src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs test/src/mesh/indexed-edge-candidate-queue.test.mjs
git commit -m "perf: skip sparse edge candidate ranks"
```

#### Sparse-rank Results

The new large-gap queue test fell from `92.137 ms` with the linear scan to `0.432 ms` with occupied-rank words. The 31 focused queue,
legalization, and mutable-index tests passed. The hot-path benchmark recorded legalization at `1.842050 ms`, `1.625458 ms`, and
`1.684867 ms`; that compact grid does not contain the sparse rank pattern from the trace.

Exact `ph4m3-st.stp` imports completed in `15.029 s`, `14.871 s`, and `14.899 s`, for a `14.899 s` median. This is 41.15% below the
`25.317 s` baseline. All three retained digest `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d`, 1 mesh, 4,248
triangles, and 2,572 vertices.

---

### Task 3: Reuse The Active Exact-Parameter Span Map

**Files:**

- Modify: `test/src/mesh/fixed-bspline-parameter-cache.test.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/fixed-bspline-parameter-cache.mjs`

**Interfaces:**

- Consumes: exact numeric `(span, parameter)` keys.
- Produces: unchanged cache behavior with `#lastSpanEntries` avoiding repeated outer-map reads.

- [x] **Step 1: Write the failing locality guard and behavior test**

Add a behavior test that stores two parameters in span 3, switches to span 4, returns to span 3, clears, and confirms all miss. Extend the source test:

```js
assert.match(source, /#lastSpanEntries/)
assert.match(source, /span\s*===\s*this\.#lastSpan\s*\?\s*this\.#lastSpanEntries/)
assert.match(source, /this\.#lastSpanEntries\s*=\s*undefined/)
```

- [x] **Step 2: Verify RED**

```bash
node --test test/src/mesh/fixed-bspline-parameter-cache.test.mjs
```

- [x] **Step 3: Implement same-span map reuse**

Preserve the exact-entry fast path, then resolve:

```js
const parameterEntries = span === this.#lastSpan ? this.#lastSpanEntries : this.#spanEntries.get(span)
const value = parameterEntries?.get(parameter)
```

Update `#lastSpan`, `#lastSpanEntries`, `#lastParameter`, and `#lastValue` together after hits/writes. Use the retained map in `set`; reset it in `clear`.

- [x] **Step 4: Verify GREEN**

```bash
node --test test/src/mesh/fixed-bspline-parameter-cache.test.mjs test/src/mesh/bspline-surface-evaluation-context.test.mjs test/src/mesh/mesh-builder-performance.test.mjs
```

- [x] **Step 5: Measure, format, and commit only a win**

Run three hot-path benchmarks and exact `moon_buggy.stp`. Retain only if the B-spline benchmark or complete import improves without digest change.

```bash
npx prettier --write src/brep/surfaces/bspline/evaluation/fixed-bspline-parameter-cache.mjs test/src/mesh/fixed-bspline-parameter-cache.test.mjs
git diff --check
git add src/brep/surfaces/bspline/evaluation/fixed-bspline-parameter-cache.mjs test/src/mesh/fixed-bspline-parameter-cache.test.mjs
git commit -m "perf: reuse active B-spline span caches"
```

#### Active-span Cache Results

All 25 focused cache, context, and source-structure tests passed. The immediate B-spline benchmark recorded `4.447492 ms`, `3.385642 ms`,
and `3.521100 ms`, for a `3.521100 ms` median, 0.81% below the pre-stage `3.550000 ms` median. Exact `piston.stp` imports completed in
`6.819 s`, `6.824 s`, and `6.777 s`, for a `6.819 s` median and a 2.03% reduction from the previous `6.960 s` retained median. Every run
kept digest `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`, 7 meshes, 4,901 triangles, and 3,674 vertices. The stage is
retained because it is generic, exact, and improves both measured paths, while the larger trace attributes 14.42 aggregate CPU-seconds to
the cache methods.

---

### Task 4: Specialize Exact Cubic Basis Evaluation

**Files:**

- Create: `test/src/mesh/bspline-basis-evaluation.test.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`

**Interfaces:**

- Consumes: expanded knots, span, parameter, degree, and derivative order.
- Produces: unchanged exports `evaluateBsplineBasisFunctions(...)` and `evaluateBsplineBasisFunctionDerivatives(...)` with cubic fast paths and generic fallbacks.

- [x] **Step 1: Write exact reference and failing source tests**

Copy the current generic basis and derivative algorithms into the test file. Use a deterministic linear-congruential generator to build 2,000 cubic cases with clamped/repeated knots, boundaries, interiors, and derivative orders 0-2. Compare every scalar with:

```js
assert.equal(Object.is(actualValue, expectedValue), true, diagnostic)
```

Require `evaluateCubicBsplineBasisFunctions` and `evaluateCubicBsplineBasisFunctionDerivatives` in production source.

- [x] **Step 2: Verify RED**

```bash
node --test test/src/mesh/bspline-basis-evaluation.test.mjs
```

Expected: numeric comparisons pass through the generic code; the source guard fails on missing helpers.

- [x] **Step 3: Implement exact cubic basis values**

Add `evaluateCubicBsplineBasisFunctions(knotVector, span, parameter)` with JSDoc. Use fixed four-entry basis/left/right arrays and unroll levels 1-3 while retaining the generic statement order, including `saved + right * value` when saved is zero. Dispatch only for `degree === 3`; keep the current generic body as fallback.

- [x] **Step 4: Implement the cubic derivative workspace**

Add `evaluateCubicBsplineBasisFunctionDerivatives(knotVector, span, parameter, derivativeOrder)` with JSDoc. Duplicate the existing derivative algorithm using a local constant `degree = 3`, fixed four-by-four `ndu`, four-entry left/right, and two-by-four work arrays. Keep loop arithmetic and final scaling unchanged. Dispatch only for `degree === 3`.

- [x] **Step 5: Verify GREEN**

```bash
node --test test/src/mesh/bspline-basis-evaluation.test.mjs test/src/mesh/bspline-surface-evaluation-context.test.mjs test/src/mesh/ap203-global-uncertainty-projection.test.mjs test/src/mesh/structured-bspline-replay.test.mjs
```

- [x] **Step 6: Measure and retain helpers independently**

Run three hot-path benchmarks and exact `moon_buggy.stp`, `piston.stp`, and `ph4m3-st.stp`. Remove either helper if it does not improve a representative complete import or changes a digest.

- [x] **Step 7: Format and commit retained code**

```bash
npx prettier --write src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs test/src/mesh/bspline-basis-evaluation.test.mjs
git diff --check
git add src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs test/src/mesh/bspline-basis-evaluation.test.mjs
git commit -m "perf: specialize exact cubic B-spline bases"
```

#### Cubic Basis Results

The 2,000-case scalar oracle passed every basis and derivative value with `Object.is`. Disabling both new dispatches reproduced the selected
structured-replay failures, confirming that they are inherited reference-parity debt. The B-spline benchmark recorded `2.823108 ms`,
`2.031583 ms`, and `2.562775 ms`, for a `2.562775 ms` median, 27.21% below the active-span stage median.

With both fast paths active, exact `piston.stp` completed in `6.756 s`, and exact `ph4m3-st.stp` completed in `13.802 s`. Disabling only the
derivative fast path increased `ph4m3-st.stp` to `14.342 s`; disabling only the basis-value fast path increased it to `14.198 s`, so both
helpers are independently retained. `mycami2.stp` completed in `138 ms` and `nasty_cheese.stp` in `650 ms`. All model digests and geometry
counts remained exact.

---

### Task 5: Let Background Import Workers Join Mesh Execution

**Files:**

- Create: `test/src/mesh/browser-mesh-job-runner.test.mjs`
- Modify: `src/mesh/jobs/browser-runner.mjs`

**Interfaces:**

- Consumes: `createBrowserMeshJobRunner({ includeCaller, workerCount, maxWorkerCount, Worker })`.
- Produces: the existing runner callback, with caller participation off by default and explicitly enabled in the compare import worker.

- [x] **Step 1: Write failing caller-lane tests**

Create a fake Worker that records construction, receives `mesh-job`, and completes through `onmessage`. Prove that `workerCount: 2` plus `includeCaller: true` constructs one worker, executes each order once across caller/worker results, forwards progress, and terminates. Prove default mode constructs two workers and executes no caller jobs. Add local and nested rejection tests. Require `includeCaller: true` in the background import worker.

Core assertion:

```js
assert.equal(fakeWorkers.length, 1)
assert.deepEqual(
    results.map((result) => result.order).sort((a, b) => a - b),
    jobs.map((job) => job.order)
)
assert.equal(new Set(executedOrders).size, jobs.length)
```

- [x] **Step 2: Verify RED**

```bash
node --test test/src/mesh/browser-mesh-job-runner.test.mjs
```

- [x] **Step 3: Add shared job claiming and completion**

Pass `includeCaller: runnerOptions.includeCaller === true`. Preserve total lane resolution and construct:

```js
const nestedWorkerCount = options.includeCaller ? Math.max(0, workerCount - 1) : workerCount
```

Extend dispatch with `runJob` and `includeCaller`. Inside its Promise executor, add JSDoc-documented `claimNextJob()`, `completeResult(result)`, and async `runCallerJobs()`. Both nested assignment and the caller loop use `claimNextJob`; all success paths use `completeResult`; all failures use `rejectOnce`. Start nested lanes first, then one caller loop with `void runCallerJobs()`.

- [x] **Step 4: Enable only the compare background worker**

```js
return {
    includeCaller: true,
    workerCount: resolveMeshWorkerCount(),
    maxWorkerCount: 2
}
```

- [x] **Step 5: Verify GREEN**

```bash
node --test test/src/mesh/browser-mesh-job-runner.test.mjs test/src/api/step-importer.test.mjs
```

- [x] **Step 6: Browser-measure, format, and commit only a win**

Run three exact single-model compare imports for a multi-job model. Require unchanged digest and improved active-import median; otherwise remove this stage.

```bash
npx prettier --write src/mesh/jobs/browser-runner.mjs test/src/mesh/browser-mesh-job-runner.test.mjs
git diff --check
git add src/mesh/jobs/browser-runner.mjs test/src/mesh/browser-mesh-job-runner.test.mjs
git commit -m "perf: let import workers join mesh execution"
```

#### Caller-lane Results

All 39 worker-runner, API, scheduler, and example tests passed. The single-model `ph4m3-st.stp` browser comparison measured `12.86 s`,
`12.84 s`, and `12.41 s` with the existing two-nested-worker topology, for a `12.84 s` median. Caller participation measured `11.79 s`,
`12.01 s`, and `11.91 s`, for an `11.91 s` median, 7.24% faster. A final retained run completed in `11.83 s` with 1 mesh, 4,248
triangles, 2,572 vertices, the same compare mismatch summary, and zero console errors or warnings.

---

### Task 6: Full Exactness And Performance Acceptance

**Files:**

- Modify: `docs/plans/2026-07-15-ap203-trace-follow-up-rendering-performance-implementation.md`

**Interfaces:**

- Consumes: all retained stages and the compare page served from this `main` checkout.
- Produces: final test, digest, trace, and browser timing evidence.

- [x] **Step 1: Run the complete suite**

```bash
npm run test:src
```

Expected: no new failure family. Record exact test totals.

- [x] **Step 2: Run all six isolated imports three times**

Run `tools/profile-src-import.mjs --progress` three times each for `moon_buggy.stp`, `piston.stp`, `mycami2.stp`, `nasty_cheese.stp`, `ph4m3-st.stp`, and `st203-bapl.stp`. Require identical digests and geometry summaries; record raw times and medians.

- [x] **Step 3: Capture fresh CPU evidence**

Profile the slowest B-spline model and `ph4m3-st.stp`. Confirm empty-rank scanning moved and report new B-spline/cache self times.

- [x] **Step 4: Run three complete browser galleries**

Verify the browser bundle revision and capture from before the first request until all 54 models and 108 cards settle. Record elapsed time, states, errors, and canonical digest. Require a median at most `113.391 s` and unchanged output.

- [x] **Step 5: Run hygiene verification**

```bash
npx prettier --check src test/src docs/plans/2026-07-15-ap203-trace-follow-up-rendering-performance-implementation.md
git diff --check
git status --short --branch
git worktree list --porcelain
```

Expected: formatting passes, branch is `main`, and exactly one worktree exists.

- [x] **Step 6: Record all raw results and commit**

Document raw timings, medians, digests, geometry counts, test totals, browser states, canonical digest, trace deltas, and reverted non-winning stages.

```bash
git add docs/plans/2026-07-15-ap203-trace-follow-up-rendering-performance-implementation.md
git commit -m "docs: record trace follow-up performance results"
```

#### Complete Suite Results

The post-review `npm run test:src` completed in `1,228.991 s` with 702 tests: 587 passed, 101 failed, 9 skipped, and 5 TODO. The previous
consolidated baseline contained 690 tests with 575 passes, 101 failures, 9 skips, and 5 TODOs. All 12 tests introduced by this pass therefore pass, while
the known failure, skip, and TODO inventories remain numerically unchanged. The focused queue, cache, cubic-basis, and caller-lane suites
also passed at their retained stage commits.

#### Final Exact Importer Results

Every raw run below retained the same complete serialized-result digest and geometry summary for its model.

| Model              | Final runs                         | Final median | Reference median | Change        | Mesh / triangles / vertices | SHA-256                                                            |
| ------------------ | ---------------------------------- | -----------: | ---------------: | ------------- | --------------------------- | ------------------------------------------------------------------ |
| `moon_buggy.stp`   | `34.284 s`, `34.483 s`, `34.341 s` |   `34.341 s` |       `35.274 s` | 2.65% faster  | 1 / 15,512 / 9,192          | `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba` |
| `piston.stp`       | `7.008 s`, `7.173 s`, `6.950 s`    |    `7.008 s` |        `6.960 s` | 0.69% slower  | 7 / 4,901 / 3,674           | `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc` |
| `mycami2.stp`      | `139 ms`, `135 ms`, `126 ms`       |     `135 ms` |         `134 ms` | 0.75% slower  | 1 / 2,192 / 1,751           | `d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59` |
| `nasty_cheese.stp` | `664 ms`, `670 ms`, `688 ms`       |     `670 ms` |         `698 ms` | 4.01% faster  | 1 / 33,669 / 28,676         | `7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291` |
| `ph4m3-st.stp`     | `14.682 s`, `14.865 s`, `14.874 s` |   `14.865 s` |       `25.317 s` | 41.29% faster | 1 / 4,248 / 2,572           | `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d` |
| `st203-bapl.stp`   | `36.560 s`, `36.585 s`, `36.504 s` |   `36.560 s` |                — | new lock      | 63 / 15,238 / 12,840        | `e1785dae12090e53e397553b2574b18f6c26b06aab8265162d3e8fba46858f0f` |

The `piston.stp` and `mycami2.stp` deltas are 48 ms and 1 ms respectively and stay within normal process variance. Unlike earlier baseline
attempts, all three final `st203-bapl.stp` profiler invocations completed without external termination.

#### Final CPU Profiles

The exact `moon_buggy.stp` profile sampled a `35.053 s` import and the exact `ph4m3-st.stp` profile sampled a `15.747 s` import. The supplied
gallery trace attributed `10.762 s` of aggregate self-time to dense queue `shift`, including one `9.704 s` profile. The hierarchical
occupancy queue reduces `shift` to `380 ms` in the final moon profile and `23 ms` in the final ph4 profile. These isolated profiles are not
the same aggregate workload as the supplied gallery trace, but they confirm that empty-rank scanning is no longer a leading cost.

| Self-time contributor                         | `moon_buggy.stp` | `ph4m3-st.stp` |
| --------------------------------------------- | ---------------: | -------------: |
| Indexed candidate queue `shift`               |         `380 ms` |        `23 ms` |
| Indexed candidate queue `upsert`              |          `10 ms` |       `233 ms` |
| Fixed B-spline cache `get` + `set`            |        `1.770 s` |       `435 ms` |
| Generic basis + derivative-basis evaluation   |        `2.781 s` |       `157 ms` |
| Cubic basis + derivative-basis specialization |           `4 ms` |       `172 ms` |
| Control-block surface-point evaluation        |        `1.509 s` |       `704 ms` |
| Indexed triangle replace + finalize           |        `3.362 s` |       `222 ms` |

The remaining moon leaders are indexed triangle replacement/finalization, generic non-cubic derivative-basis evaluation, garbage
collection, and replay bookkeeping. The remaining ph4 leaders are replay adjacency/state construction, control-block point evaluation,
and garbage collection. The next substantial optimization therefore needs a new replay/index design rather than another empty-rank or
cubic-basis micro-optimization.

#### Final Browser Results

The checkout was verified before capture. Each fresh page completed 54 models and 108/108 ready
cards, retained 34 match / 15 mixed / 5 reference-issue summaries, produced zero console or page errors, and retained the canonical
timing-free structural projection SHA-256 `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`.

| Gallery run |     Elapsed | Cards   | Summary states                          | Errors | Canonical SHA-256                                                  |
| ----------- | ----------: | ------- | --------------------------------------- | -----: | ------------------------------------------------------------------ |
| 1           | `120.589 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 2           | `121.650 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 3           | `120.317 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |

The sorted median is `120.589 s`, 5.401 s or 4.29% faster than the previous `125.990 s` median. It misses the deliberately aggressive
`113.391 s` gate by `7.198 s`; the miss is recorded rather than presented as a pass. All four approved implementation stages were retained
because their focused measurements improved and their exact-output gates passed. No additional pool-width or scheduling change was added:
that would be a separate scheduling/memory design, and the previously measured full descending size sort predicted a worse makespan.

After the review fix, one additional current-code gallery sanity run completed in `120.953 s` with the same 108/108 cards, 34/15/5
inventory, canonical digest, and zero browser errors. It confirms that synchronous worker-assignment error handling does not change the
normal rendering path; it is not substituted into the pre-review three-run median.

#### Final Hygiene And Release Evidence

The 13 files changed since the implementation baseline pass their targeted Prettier checks; `package-lock.json` also passes with its existing
tab-preserving format. `git diff --check` passes. A fresh combined changed-area run passed 62/62 tests, covering the public importer and real
0805 fixture, queue, cache, exact cubic basis paths, caller participation, scheduler, and compare-page wiring. Independent review identified
one synchronous nested-worker `postMessage` failure path that could reject without cleanup or remain pending after a later assignment. Two
RED regression tests reproduced both variants; commit `56dc1ec` now routes them through the single-rejection/worker-termination path. The
same review prompted exact cubic coverage for third derivatives, signed zero, scaled knots, repeated knots, and periodic windows. The broader
repository-wide Prettier check remains red on 146 files that predate and are outside this pass; those unrelated files were not reformatted.
Release metadata is synchronized at `0.0.30` in `package.json` and `package-lock.json`, and `npm pack --dry-run --json` resolves the package
at version `0.0.30`.
