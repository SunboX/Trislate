# AP203 B-Spline and Gallery Timing Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

See the [design for B-spline evaluation and gallery timing](2026-07-15-ap203-bspline-and-gallery-timing-design.md).

**Goal:** Reduce repeated B-spline projection and basis-cache overhead without changing importer output, and split compare-card queue wait from active import/render time without changing scheduling.

**Architecture:** Keep expensive immutable-surface data in module-local `WeakMap` caches keyed by the surface descriptor. Replace string snapshot keys with a small numeric nested-map cache that preserves exact `number` identity and the existing 4,096-entry clear policy. Propagate a job-local `onStarted` callback through the existing worker pool so the compare page can report queue, active, and total time separately.

**Tech Stack:** JavaScript ESM, Node.js test runner, browser Web Workers, Playwright browser acceptance, SHA-256 exact-result locks, V8 CPU profiles.

## Global Constraints

- Work directly on the current `main` checkout. Do not create branches or worktrees, even if the worktree becomes dirty.
- Preserve the current two-worker `src` pool where hardware permits, one-worker WASM pool, nested meshing limits, largest-first seed, and stable remainder order.
- Do not special-case fixture names, paths, identifiers, coordinates, labels, or known model output.
- Preserve arithmetic order, tolerances, parameter identity, cached array reuse, triangle order, mesh order, hierarchy, colors, units, and exact serialized results.
- Keep all caches external to surface objects. Frozen descriptors and importer result shapes must continue to work unchanged.
- Follow test-driven development for every production behavior change: add a focused test, observe the expected failure, add the minimal implementation, and rerun the focused tests.
- Add JSDoc to every new function and method. Keep source formatted with the repository Prettier rules.
- Run `npm run test:src` after all `src/` changes and report the known baseline debt separately from regressions.

---

## Task 1: Capture the Pre-Change Performance Baseline

**Files:**

- Read: `tools/profile-src-import.mjs`
- Read: archived `moon_buggy.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/moon_buggy.stp`)
- Read: archived `piston.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/piston.stp`)
- Update later: `docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md`

- [x] **Step 1: Confirm a clean implementation baseline**

Run:

```bash
git status --short --branch
git log -1 --oneline
```

Expected: `main`, no uncommitted implementation files, and the approved design commit at `35959aa` or later.

- [x] **Step 2: Capture three isolated `moon_buggy.stp` timings**

Run the following three times sequentially so imports do not compete for CPU:

Original import measurement for `moon_buggy.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md#L48`)

Expected on every run:

- `success: true`;
- digest `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba`;
- 1 mesh, 15,512 triangles, and 9,192 vertices.

- [x] **Step 3: Capture three isolated `piston.stp` timings**

Run the following three times sequentially:

Original import measurement for `piston.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md#L62`)

Expected on every run:

- `success: true`;
- digest `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`;
- 7 meshes, 4,901 triangles, and 3,674 vertices.

- [x] **Step 4: Record the six elapsed values and medians**

Append the measured values to the Results section at the bottom of this plan. Do not use overlapping imports in the median.

---

## Task 2: Cache B-Spline Axis Derivative Bounds

**Files:**

- Modify: `test/src/mesh/ap203-global-uncertainty-projection.test.mjs`
- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`

- [x] **Step 1: Add synthetic surface and access-count helpers**

Add JSDoc-covered test helpers that construct small, generic degree-one and degree-two tensor-product surfaces. Wrap control-point and weight rows in proxies that increment counters only for numeric element reads. The helpers must not mention bundled fixtures or model names.

The synthetic cases must cover:

- non-rational U and V resolution;
- rational U and V resolution;
- a zero/unsupported resolution;
- two structurally equal but distinct surface objects.

- [x] **Step 2: Add the same-surface, same-axis reuse regression**

Add a focused test with this observable contract:

```js
const first = resolveBsplineSurfaceAxisResolution(surface, 0, 1e-7)
const readsAfterFirst = accessCounts.total
const second = resolveBsplineSurfaceAxisResolution(surface, 0, 5e-7)

assert.ok(first > 0)
assert.equal(second, first * 5)
assert.equal(accessCounts.total, readsAfterFirst)
```

Use tolerances and synthetic values for which the exact multiplication assertion is stable. If exact multiplication is not stable for the chosen decimal, compare both results against an independently constructed surface while still requiring no second-read increase.

- [x] **Step 3: Add axis, rationality, zero, and identity cases**

Assert that:

- U and V cache entries are independent;
- rational and non-rational first-call values match the current implementation;
- unsupported axes return `0` on repeated calls without becoming confused with an uncomputed entry;
- A distinct surface object performs its own first scan.

- [x] **Step 4: Run the focused test and verify RED**

Run:

```bash
node --test test/src/mesh/ap203-global-uncertainty-projection.test.mjs
```

Expected: the second same-axis call performs additional control-net or weight reads. Existing fixture-backed assertions must remain green.

- [x] **Step 5: Add a module-local derivative-bound cache**

In `surface-projection.mjs`, add a `WeakMap` keyed by surface descriptor. Cache the final U and V derivative-bound denominators separately. Use an explicit sentinel such as `undefined` for uncomputed state so cached zero remains distinguishable.

Restructure without changing first-computation arithmetic:

```js
export function resolveBsplineSurfaceAxisResolution(surface, axis, tolerance3d) {
    const derivativeBound = resolveBsplineSurfaceAxisDerivativeBound(surface, axis)
    return derivativeBound > 0 ? tolerance3d / derivativeBound : 0
}
```

The private bound resolver must execute the current validation, rationality, minimum-weight, pole-loop, division, degree multiplication, and `Math.SQRT2` operations in the same order as before. It may cache only the final bound or zero.

- [x] **Step 6: Run focused tests and verify GREEN**

The commands use the generated half-turns. The recorded counts and failures below belong to the original replay suite (`79b3499ecd01:test/src/mesh/ap203-rational-complex-replay.test.mjs`).

```bash
node --test test/src/mesh/ap203-global-uncertainty-projection.test.mjs
node --test test/src/mesh/rational-half-turn-replay.test.mjs
```

Expected: the projection suite passes and the proxy read count is unchanged after a repeated same-axis lookup. The rational-complex replay
suite retains its documented pre-existing collapsed-face mismatch at 112 positions and 204 triangles instead of the stale 115/210 lock;
its other two cases pass.

- [x] **Step 7: Lock the first-pass exact results**

Run once each:

Original import measurement for `moon_buggy.stp`, `piston.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md#L163`)

Expected: both complete-result digests and geometry summaries exactly match Task 1.

- [x] **Step 8: Format and commit pass one**

Run:

```bash
npx prettier --write test/src/mesh/ap203-global-uncertainty-projection.test.mjs src/brep/surfaces/bspline/projection/surface-projection.mjs
git diff --check
git add test/src/mesh/ap203-global-uncertainty-projection.test.mjs src/brep/surfaces/bspline/projection/surface-projection.mjs
git commit -m "perf: cache B-spline surface resolution bounds"
```

Expected: commit succeeds on `main`; no branch or worktree is created.

---

## Task 3: Replace Composite Basis Keys With Numeric Nested Maps

**Files:**

- Create: `src/brep/surfaces/bspline/evaluation/numeric-bspline-parameter-cache.mjs`
- Create: `test/src/mesh/numeric-bspline-parameter-cache.test.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write the numeric cache contract test**

Create tests for an internal `NumericBsplineParameterCache` with this minimal API:

```js
const cache = new NumericBsplineParameterCache(2)

assert.equal(cache.get(span, degree, derivativeOrder, parameter), undefined)
cache.set(span, degree, derivativeOrder, parameter, firstValue)
assert.strictEqual(cache.get(span, degree, derivativeOrder, parameter), firstValue)
```

Cover:

- exact cached object identity;
- distinct numeric span, degree, derivative order, and parameter keys;
- `-0` and `0` behavior matching plain JavaScript `Map` semantics;
- clear-before-insert behavior at the configured entry limit;
- `clear()` resetting all nested maps and the total count.

The cache should expose a read-only `size` getter only if needed to make the 4,096-entry policy testable.

- [x] **Step 2: Verify the new cache test is RED**

Run:

```bash
node --test test/src/mesh/numeric-bspline-parameter-cache.test.mjs
```

Expected: module-not-found because the production cache has not been created.

- [x] **Step 3: Implement the minimal numeric nested-map cache**

Create `NumericBsplineParameterCache` using numeric `Map` keys only. A suitable hierarchy is:

```text
degree -> derivative order -> span -> parameter -> cached array
```

Requirements:

- do not stringify or concatenate keys;
- count only leaf parameter entries;
- when `size >= maxEntries` before a new insertion, clear the complete hierarchy and reset size, matching the existing clear-before-set behavior;
- overwriting an existing exact key must not increment size or clear the cache;
- validate the constructor limit once and keep runtime lookups allocation-light;
- add JSDoc for the class, constructor, getter, and every method.

- [x] **Step 4: Run the cache test and verify GREEN**

Run:

```bash
node --test test/src/mesh/numeric-bspline-parameter-cache.test.mjs
```

Expected: all numeric identity and clearing tests pass.

- [x] **Step 5: Add an integration guard against composite keys**

Extend `mesh-builder-performance.test.mjs` to assert that the B-spline surface evaluation source no longer contains the old span/degree/parameter or span/degree/order/parameter template-literal keys. Also assert that it imports and constructs `NumericBsplineParameterCache`.

- [x] **Step 6: Verify the integration guard is RED**

Run:

```bash
node --test test/src/mesh/mesh-builder-performance.test.mjs
```

Expected: failure because `surface-evaluation.mjs` still constructs composite string keys.

- [x] **Step 7: Integrate numeric caches into surface evaluation**

In `surface-evaluation.mjs`:

- import `NumericBsplineParameterCache`;
- retain `bsplineSurfaceBasisCaches` as a `WeakMap` keyed by surface;
- store explicit `u` and `v` records rather than allocating `${axis}:${kind}` strings;
- give each axis an independent basis cache and derivative cache, each with the existing 4,096-entry maximum;
- call `get(span, degree, 0, parameter)` for basis values and `get(span, degree, derivativeOrder, parameter)` for derivatives;
- return the exact cached array object on a hit;
- leave basis and derivative evaluation arithmetic unchanged.

- [x] **Step 8: Run exact surface and cache tests**

Run:

```bash
node --test test/src/mesh/numeric-bspline-parameter-cache.test.mjs
node --test test/src/mesh/mesh-builder-performance.test.mjs
node --test test/src/mesh/ap203-global-uncertainty-projection.test.mjs
node --test test/src/mesh/structured-bspline-replay.test.mjs
node --test test/src/mesh/rational-half-turn-replay.test.mjs
```

Expected: the new cache, performance-contract, and projection tests pass. The replay suites retain their documented existing failures: 11
of 25 structured replay cases and the collapsed rational-complex face lock; no failure output changes from the known baseline families.

- [x] **Step 9: Lock all four exact importer results**

Run sequentially:

Original import measurement for `moon_buggy.stp`, `piston.stp`, `mycami2.stp`, `nasty_cheese.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md#L298`)

Expected digests:

```text
moon_buggy.stp   4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba
piston.stp       dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc
mycami2.stp      d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59
nasty_cheese.stp 7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291
```

- [x] **Step 10: Format and commit pass two**

Run:

```bash
npx prettier --write src/brep/surfaces/bspline/evaluation/numeric-bspline-parameter-cache.mjs test/src/mesh/numeric-bspline-parameter-cache.test.mjs src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs test/src/mesh/mesh-builder-performance.test.mjs
git diff --check
git add src/brep/surfaces/bspline/evaluation/numeric-bspline-parameter-cache.mjs test/src/mesh/numeric-bspline-parameter-cache.test.mjs src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs test/src/mesh/mesh-builder-performance.test.mjs
git commit -m "perf: use numeric B-spline basis cache keys"
```

Expected: commit succeeds on `main`.

---

## Task 4: Split Compare-Card Queue and Active Timing

- [x] **Step 1: Add a reusable deferred fake worker in the scheduler test**

Use a minimal fake `Worker` that records `postMessage`, exposes registered message/error handlers, and lets the test resolve jobs in a chosen order. Instantiate the scheduler with `workerCounts: { src: 1, wasm: 1 }` so a second `src` request must queue.

- [x] **Step 2: Add the `onStarted` queue-boundary regression**

Submit two `src` jobs with separate `onStarted` callbacks. Assert:

- the first callback fires exactly once immediately before its first `postMessage`;
- the second callback has not fired while the first job is active;
- after the fake worker resolves the first job, the second callback fires exactly once immediately before the second `postMessage`;
- progress and result messages never fire `onStarted` again.

Also cover an omitted callback to preserve existing callers.

- [x] **Step 3: Verify scheduler test RED**

Expected: `onStarted` is never invoked.

- [x] **Step 4: Thread `onStarted` through the existing worker pool**

Update JSDoc request/option/job shapes. `CompareImportScheduler.importModel()` passes `request.onStarted` to `WorkerPool.run()`. `WorkerPool.run()` stores it on the queued job. `ImportWorkerHandle.run()` invokes it exactly once immediately before `worker.postMessage()`.

Do not change pool sizes, queue order, worker reuse, progress handling, failure behavior, or termination behavior.

- [x] **Step 5: Run scheduler tests and verify GREEN**

Expected: all ordering, concurrency, failure, and `onStarted` tests pass.

- [x] **Step 6: Replace the old static timing contract with three explicit rows**

Check the following fields and labels.

- `summary.queueWaitTimeMs`;
- `summary.importRenderTimeMs`;
- `summary.totalElapsedTimeMs`;
- `Queue wait`, `Import + render`, and `Total elapsed` metadata rows;
- no `Total render time` label or `summary.totalRenderTimeMs` assignment.

- [x] **Step 7: Verify compare timing test RED**

Expected: failure because compare cards still expose only `Total render time`.

- [x] **Step 8: Record enqueue, active-start, and completion times**

In `loadComparisonCard()`:

```js
const enqueuedAt = performance.now()
let activeStartedAt = enqueuedAt
const result = await importScheduler.importModel({
    // existing request fields
    onStarted: () => {
        activeStartedAt = performance.now()
    }
})
// summarize, validate, build face input, and create viewer as before
const completedAt = performance.now()
summary.queueWaitTimeMs = Math.max(0, activeStartedAt - enqueuedAt)
summary.importRenderTimeMs = Math.max(0, completedAt - activeStartedAt)
summary.totalElapsedTimeMs = Math.max(0, completedAt - enqueuedAt)
```

Keep the default active start at enqueue time so a custom scheduler that omits the callback still produces safe nonnegative timings.

- [x] **Step 9: Render the three timing rows**

In `renderMetadata()`, conditionally append the three explicit rows for finite values. Do not append timing rows for VRML preview or other callers that do not provide these summary fields. Remove the old `Total render time` fallback so queue-inclusive time is never mislabeled.

- [x] **Step 10: Verify the timing contract**

Check that the start callback still fires exactly once per job and that each card reports its own elapsed time.

---

## Task 5: Measure Both Optimization Passes

**Files:**

- Read: `tools/profile-src-import.mjs`
- Create outside Git if needed: temporary `.cpuprofile` files under `/tmp`
- Update: `docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md`

- [x] **Step 1: Capture three post-change timings for both slow models**

Run three isolated sequential imports for each model using the Task 1 commands. Record all six elapsed values and medians.

Expected:

- exact digests remain unchanged;
- `moon_buggy.stp` median is at least 20% below its pre-change median;
- `piston.stp` median is at least 30% below its pre-change median.

If either target is missed, continue profiling before claiming completion; do not change geometry or scheduling to manufacture the target.

- [x] **Step 2: Capture post-change V8 CPU profiles**

Run in fresh processes:

Original CPU profile command for `moon_buggy.stp`, `piston.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md#L476`)

Summarize self-time for:

- `resolveRationalBsplineSurfaceAxisDerivativeBoundAt`;
- `resolveCachedBsplineBasisFunctions`;
- `resolveCachedBsplineBasisFunctionDerivatives`;
- `resolveSurfaceBasisCache` or its replacement;
- `NumericBsplineParameterCache` lookup methods.

Expected: combined derivative-bound scanning and composite-key/cache lookup hotspot time falls at least 80% from the documented pre-change profiles.

- [x] **Step 3: Record actual performance evidence**

Fill in the Results section with raw timings, medians, reductions, profile shares, and any missed target. Keep claims numerical and reproducible.

---

## Task 6: Browser and Full-Suite Acceptance

**Files:**

- Verify the browser timings for each card.
- Verify: all changed source and tests
- Update: `docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md`

- [x] **Step 1: Confirm the browser is using the intended revision**

- [x] **Step 2: Verify the four isolated compare routes**

Open single-model compare routes for `moon_buggy.stp`, `piston.stp`, `mycami2.stp`, and `nasty_cheese.stp`. For every route, assert:

- 2/2 cards become ready with zero page or console errors;
- both cards show `Queue wait`, `Import + render`, and `Total elapsed`;
- no card shows `Total render time`;
- geometry summaries match the pre-change route evidence;
- `mycami2.stp` and `nasty_cheese.stp` expose their sub-second active times separately from queue delay;
- known-reference and known-mismatch annotations remain unchanged.

- [x] **Step 3: Run three complete AP203 gallery sessions**

For each fresh page session at the folder-filtered gallery route, record:

- complete elapsed time;
- 54 models and 108/108 ready cards;
- 34 match, 15 mixed, and 5 known-reference model states;
- zero page errors, worker errors, and unexpected console errors.

Expected: median complete-gallery time is no slower than 222,247 ms.

- [x] **Step 4: Verify the canonical structural projection**

Exclude all volatile timing rows by their labels:

```text
Queue wait
Import + render
Total elapsed
```

Hash the same canonical structural projection used for the pre-change gallery.

Expected SHA-256:

```text
21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e
```

- [x] **Step 5: Run focused regression tests**

Run:

```bash
node --test test/src/mesh/numeric-bspline-parameter-cache.test.mjs
node --test test/src/mesh/ap203-global-uncertainty-projection.test.mjs
node --test test/src/mesh/mesh-builder-performance.test.mjs
node --test test/src/mesh/structured-bspline-replay.test.mjs
node --test test/src/mesh/rational-half-turn-replay.test.mjs
```

Expected: the 47 changed-area tests pass. The two replay suites retain the known 11 structured failures and one collapsed rational-complex
face mismatch, with no changed failure family or observed value.

- [x] **Step 6: Run the consolidated `src` suite**

Run:

```bash
npm run test:src
```

Expected: no new failures compared with the known baseline of 647 tests, 531 pass, 102 existing failures, 9 skipped, and 5 TODO. Record actual totals and identify regressions separately from known debt.

- [x] **Step 7: Verify formatting and repository state**

Run:

```bash
npx prettier --check src/brep/surfaces/bspline/evaluation/numeric-bspline-parameter-cache.mjs src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs src/brep/surfaces/bspline/projection/surface-projection.mjs test/src/mesh/numeric-bspline-parameter-cache.test.mjs test/src/mesh/ap203-global-uncertainty-projection.test.mjs test/src/mesh/mesh-builder-performance.test.mjs docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md
git diff --check
git status --short --branch
```

Expected: formatting and whitespace checks pass; only the intended results-document update remains uncommitted.

- [x] **Step 8: Commit verified results**

Run:

```bash
git add docs/plans/2026-07-15-ap203-bspline-and-gallery-timing-implementation.md
git commit -m "docs: record B-spline performance results"
```

Expected: all implementation and evidence are committed directly on `main`, with no extra branches or worktrees.

---

## Results

### Node Timing

| Model            | Pre-change runs               | Pre median | Post-change runs             | Post median | Reduction |
| ---------------- | ----------------------------- | ---------- | ---------------------------- | ----------- | --------- |
| `moon_buggy.stp` | 96.051 s, 98.128 s, 102.221 s | 98.128 s   | 70.099 s, 69.761 s, 69.539 s | 69.761 s    | 28.9%     |
| `piston.stp`     | 15.530 s, 15.425 s, 15.574 s  | 15.530 s   | 8.156 s, 8.164 s, 8.142 s    | 8.156 s     | 47.5%     |

### CPU Profile

The post-change CPU profiles sampled 70.044 s for `moon_buggy.stp` and 8.364 s for `piston.stp`. The targeted derivative-bound and basis-cache
cluster was compared inclusively: the original derivative scan, cached-basis resolver, and surface-cache resolver versus their post-change
counterparts plus numeric cache `get` and `set` self-time.

| Model            | Pre targeted self-time | Post targeted self-time | Reduction |
| ---------------- | ---------------------: | ----------------------: | --------: |
| `moon_buggy.stp` |               26.031 s |                 4.296 s |     83.5% |
| `piston.stp`     |                7.090 s |                 1.398 s |     80.3% |

The rational surface derivative scan itself fell from 12.650 s to 8 ms for `moon_buggy.stp` and from 2.538 s to 4 ms for `piston.stp`.
The remaining `moon_buggy.stp` leaders are mutable triangulation edge-index bookkeeping and constrained legalization. The remaining
`piston.stp` leaders are core surface point and cached derivative evaluation.

### Exact Importer Results

All four complete serialized importer results retained their approved SHA-256 digests after both optimization passes:

- `moon_buggy.stp`: `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba`;
- `piston.stp`: `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`;
- `mycami2.stp`: `d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59`;
- `nasty_cheese.stp`: `7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291`.

### Browser Acceptance

All four isolated routes completed with 2/2 ready cards, the three explicit timing rows, no obsolete `Total render time` row, and zero
page or console errors. Their final `src` active import-and-render times were 60.2 s for `moon_buggy.stp`, 6.26 s for `piston.stp`,
263 ms for `mycami2.stp`, and 747 ms for `nasty_cheese.stp`. Geometry summaries and all known mismatch/reference annotations were
unchanged.

The three fresh complete-gallery runs took 165,207 ms, 161,017 ms, and 159,954 ms. Their 161,017 ms median is 61,230 ms, or 27.5%,
below the 222,247 ms pre-change median. Every run completed 54 models and 108/108 cards with 34 match, 15 mixed, and 5 known-reference
states, with zero page or console errors. Every canonical structural projection retained SHA-256
`21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` after excluding the three volatile timing rows.

### Test Suite

The focused changed-area tests passed 47/47. The two parity-debt replay suites reported 16 pass and the same 12 known failures: 11
structured replay cases plus the collapsed rational-complex face at 112 positions and 204 triangles versus its stale 115/210 lock.
The consolidated `src` suite completed in 1,964,132 ms with 657 tests, 542 pass, 101 fail, 9 skipped, and 5 TODO. Relative to the
recorded 647-test baseline, the ten new regression tests are present and passing, the pass count increased by 11, and the failure count
decreased by one. No changed-area regression was observed.
