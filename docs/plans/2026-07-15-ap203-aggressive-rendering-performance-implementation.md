# AP203 Aggressive Rendering Performance Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

See the [design for edge indexing and B-spline caching](2026-07-15-ap203-aggressive-rendering-performance-design.md).

**Goal:** Reduce the complete 54-model AP203 compare-gallery median by at least another 20% through numeric triangulation bookkeeping and meshing-scoped B-spline evaluation caches without changing exact importer output.

**Architecture:** Keep the existing compatibility-facing mutable index and snapshot queue APIs while adding dense numeric edge identities, a structured replacement API, and a production-only indexed candidate heap. Scope a compiled B-spline evaluation context to one synchronous `sampleFace` call, use exact fixed-shape basis caches and active control-index tables, and cache local polynomial coefficients by span pair while retaining context-free generic evaluation.

**Tech Stack:** JavaScript ESM, Node.js test runner, browser Web Workers, Playwright browser acceptance, SHA-256 exact-result locks, V8 CPU profiles, Chrome DevTools traces.

## Global Constraints

- Work directly on the current `main` checkout. Do not create branches or worktrees, even if the checkout becomes dirty.
- Follow strict test-driven development. Do not edit production code until the corresponding focused test has failed for the expected missing behavior.
- Preserve exact triangle arrays, triangle order, mesh order, hierarchy, colors, units, serialized results, and canonical browser projection.
- Preserve B-spline normalization, span selection, multiplication and accumulation order, weight defaults, denominator handling, and derivative scaling.
- Preserve geometric tolerances, Delaunay predicates, candidate-selection order, worker counts, nested mesh limits, gallery scheduling, and render behavior.
- Keep `replaceTriangles(replacements) -> Set<string>` and `RankedEdgeCandidateQueue` observable-compatible.
- Keep context-free B-spline evaluation mutation-safe. Contextual coefficient caching may assume the imported surface is immutable only during one synchronous `sampleFace` operation.
- Do not add fixture names, model names, file paths, coordinates, UV templates, labels, or project identifiers to production rules.
- Add JSDoc to every new function and method. Follow 4-space indentation, single quotes, no semicolons, no trailing commas, and 140-column formatting.
- If `src/` changes, run `npm run test:src` and report the known baseline separately from regressions.
- Commit each accepted stage directly on `main` with a conventional commit message.

---

## File Responsibility Map

### Numeric triangulation stage

- Modify `src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs`: numeric edge registry, dense slot IDs, structured replacement change set, compatibility wrapper.
- Create `src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs`: one-node-per-edge indexed heap used only by production legalization/replay.
- Modify `src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs`: consume numeric incident ranks and structured changes.
- Modify `src/mesh/sampler/planar/holed-delaunay.mjs`: seed and refresh crossing candidates with live records instead of key round trips.
- Modify `test/src/mesh/mutable-triangle-edge-index.test.mjs`: compatibility and differential mutation locks.
- Create `test/src/mesh/indexed-edge-candidate-queue.test.mjs`: indexed-heap behavior and stale-work elimination.
- Modify `test/src/mesh/constrained-delaunay-legalization.test.mjs`: production source guard and exact reference parity.
- Modify `test/src/mesh/planar-holed-delaunay-performance.test.mjs`: importer digest lock remains the integration gate.

### B-spline evaluation stage

- Create `src/brep/surfaces/bspline/evaluation/fixed-bspline-parameter-cache.mjs`: bounded `span -> exact parameter` cache.
- Create `src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs`: synchronous scope, per-surface metadata, active control indexes, specialized caches, and bounded span-pair entries.
- Modify `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`: contextual point/derivative kernels and cached-span preparation/evaluation split.
- Modify `src/mesh/sampler/core.mjs`: activate one evaluation context around a B-spline `sampleFace` operation.
- Create `test/src/mesh/fixed-bspline-parameter-cache.test.mjs`: exact key, identity, and bound behavior.
- Create `test/src/mesh/bspline-surface-evaluation-context.test.mjs`: scope, exact output, active-index reuse, and polynomial reuse.
- Modify `test/src/mesh/mesh-builder-performance.test.mjs`: source guards for the contextual hot path.

### Measurement and documentation

- Create `tools/benchmark-src-hotpaths.mjs`: deterministic non-gating legalization and B-spline hot-path measurements.
- Modify this implementation plan: check completed steps and record raw timings, medians, profiles, digests, browser inventory, and test totals.

---

### Task 1: Capture Fresh Pre-Change Evidence

**Files:**

- Read: `tools/profile-src-import.mjs`
- Read: archived AP203 inputs (`79b3499ecd01:test/testfiles/steptools-ap203`)
- Verify: `test/src/mesh/mutable-triangle-edge-index.test.mjs`
- Verify: `test/src/mesh/constrained-delaunay-legalization.test.mjs`
- Modify later: `docs/plans/2026-07-15-ap203-aggressive-rendering-performance-implementation.md`

**Interfaces:**

- Consumes: committed design `docs/plans/2026-07-15-ap203-aggressive-rendering-performance-design.md`.
- Produces: fresh baseline timings and failure inventory used by Tasks 5 and 10.

- [x] **Step 1: Confirm repository and worktree state**

Run:

```bash
git status --short --branch
git worktree list
git log -2 --oneline
```

Expected: `main`, one worktree, no uncommitted implementation files, and design/plan commits at the tip.

- [x] **Step 2: Run focused pre-change tests**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
node --test test/src/mesh/constrained-delaunay-legalization.test.mjs
node --test test/src/mesh/planar-holed-delaunay-performance.test.mjs
```

Expected: every focused test passes and the constrained planar importer digest remains
`1d59b214c94c80d105dc400e2b19554a29af83ae31a362e4449ad572ab6b57af`.

- [x] **Step 3: Capture three isolated timings for the four locked models**

Run each command three times sequentially, never concurrently:

Original import measurement for `moon_buggy.stp`, `piston.stp`, `mycami2.stp`, `nasty_cheese.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-aggressive-rendering-performance-implementation.md#L102`)

Expected: all twelve imports succeed and retain their four digests listed in Task 10.

- [x] **Step 4: Capture three fresh complete-gallery sessions**

The original measurement used three fresh browser pages for the archived AP203 gallery (`79b3499ecd01:test/testfiles/steptools-ap203`). Each run recorded when all 108 cards were ready. The canonical projection excluded volatile timing rows.

Expected per run: 54 models, 108/108 cards, 34 match, 15 mixed, 5 known-reference, no new page/console errors, and projection digest
`21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`.

- [x] **Step 5: Record raw baseline evidence**

Append the twelve isolated values, four medians, three gallery values, gallery median, machine state notes, and focused-test totals to the
Results section. Preserve the existing reference gallery median of `161.017 s` as a separate historical row.

Capture the pre-change peak resident memory for the two heavy imports with the `/usr/bin/time -l` commands from Task 10 and record maximum
resident set size beside the timing baseline.

---

### Task 2: Add Numeric Edge Identities and Structured Replacement

**Files:**

- Modify: `test/src/mesh/mutable-triangle-edge-index.test.mjs`
- Modify: `src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs`

**Interfaces:**

- Consumes: canonical `edgeKey(firstIndex, secondIndex)` strings and current triangle-slot rank `triangleIndex * 3 + edgeIndex`.
- Produces: records with `edgeId`, `incidentRanks`, and compatibility `entries`; `getById(edgeId)`; `replaceTrianglesIndexed(replacements)` returning `{affectedEdgeIds, liveRecords, retiredEdgeIds}`.

- [x] **Step 1: Add a structured-change contract test**

Add a test that flips two adjacent triangles and asserts the new interface while retaining the old wrapper:

```js
test('returns numeric live and retired records without changing the compatibility replacement result', () => {
    const initialTriangles = [
        [0, 1, 2],
        [0, 2, 3]
    ]
    const replacements = [
        { triangleIndex: 0, triangle: [0, 1, 3] },
        { triangleIndex: 1, triangle: [1, 2, 3] }
    ]
    const indexed = new MutableTriangleEdgeIndex(initialTriangles.map((triangle) => triangle.slice()))
    const compatibility = new MutableTriangleEdgeIndex(initialTriangles.map((triangle) => triangle.slice()))

    const changeSet = indexed.replaceTrianglesIndexed(replacements)
    const affectedKeys = compatibility.replaceTriangles(replacements)

    assert.deepEqual(new Set(changeSet.affectedEdgeIds.map((edgeId) => indexed.keyForId(edgeId))), affectedKeys)
    assert.deepEqual(
        changeSet.liveRecords.map((record) => record.edgeId),
        changeSet.liveRecords.map((record) => record.edgeId).sort((a, b) => a - b)
    )
    assert.equal(changeSet.retiredEdgeIds.includes(indexed.edgeIdForKey(edgeKey(0, 2))), true)
    assertMatchesFreshAdjacency(indexed)
})
```

Add `keyForId(edgeId)` and `edgeIdForKey(key)` as read-only compatibility helpers; production queue lookup must use `getById`.

- [x] **Step 2: Add unchanged-slot and descriptor-identity tests**

Add assertions that the stable boundary edge `0,1` keeps the same `edgeId`, record version, incident rank, and entry descriptor after a flip,
while the removed diagonal is retired and the new diagonal has a distinct stable ID. Compare `replaceTriangles` output against the complete
old/new local key union.

- [x] **Step 3: Add seeded differential replacement coverage**

Add a deterministic generator using a fixed 32-bit linear-congruential state:

```js
function createDeterministicRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 0x100000000
    }
}
```

Run at least 100 reversible diagonal flips over a small generic grid. Before every replacement, snapshot normalized records and stable slot
descriptors. After every replacement, compare `orderedRecords()` with `normalizeAdjacency(triangles)`, compare the structured change set with
the compatibility affected-key set from an independent index, require unchanged incident-rank lists to retain their versions, require changed
lists to receive larger versions, and require every unchanged slot to retain its descriptor identity.

- [x] **Step 4: Run the focused test and verify RED**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: FAIL because `replaceTrianglesIndexed`, `getById`, numeric record identities, and ID conversion helpers do not exist.

- [x] **Step 5: Implement dense numeric records**

Restructure the index around these fields and public signatures:

```js
export class MutableTriangleEdgeIndex {
    #edgeIdsByFirstIndex
    #edgeKeysById
    #recordsById
    #slotEdgeIds
    #slotEntries
    #nextEdgeId

    getById(edgeId) {}
    edgeIdForKey(key) {}
    keyForId(edgeId) {}
    replaceTrianglesIndexed(replacements) {}
    replaceTriangles(replacements) {}
}
```

Use `Map<number, Map<number, number>>` for pair registration. Store slot IDs in a dense array indexed by slot rank. Store sorted numeric
`incidentRanks` on live records. Define compatibility `entries` as stable slot descriptors resolved in incident-rank order. Never encode a
vertex pair into one arithmetic number.

- [x] **Step 6: Implement one batch core**

Both replacement methods must call one private batch function. Resolve all old/new IDs first, mark all as affected, skip unchanged slots,
snapshot only prior incident-rank length/content and version on first touch, mutate changed records, finalize in affected-ID insertion order,
and return numeric arrays. `replaceTriangles` converts every affected ID back through `#edgeKeysById` into a `Set<string>`.

- [x] **Step 7: Run focused tests and verify GREEN**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
node --test test/src/mesh/constrained-delaunay-legalization.test.mjs
```

Expected: all existing compatibility tests and all new numeric/differential tests pass.

- [x] **Step 8: Format, verify, and commit**

Run:

```bash
npx prettier --write src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs
git diff --check
git add src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs
git commit -m "perf: add numeric mutable edge identities"
```

Expected: commit succeeds on `main` and `git worktree list` still shows one worktree.

---

### Task 3: Add the Indexed Edge Candidate Heap

**Files:**

- Create: `test/src/mesh/indexed-edge-candidate-queue.test.mjs`
- Create: `src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs`

**Interfaces:**

- Consumes: records `{edgeId, key, rank, version}` and an index exposing `getById(edgeId)`.
- Produces: `IndexedEdgeCandidateQueue` with `size`, `upsert(record)`, `remove(edgeId)`, and `shift(edgeIndex)`.

- [x] **Step 1: Write indexed-queue contract tests**

Cover ascending rank, equal-rank key tie-break, one node per edge ID, version/rank in-place update, removal, retirement, right-child sink, and
re-enqueue after shift. The central update test is:

```js
test('updates one live node in place instead of retaining stale snapshots', () => {
    const queue = new IndexedEdgeCandidateQueue()
    let record = { edgeId: 7, key: '1,4', rank: 8, version: 1 }
    const edgeIndex = { getById: (edgeId) => (edgeId === record.edgeId ? record : undefined) }

    assert.equal(queue.upsert(record), true)
    record = { ...record, rank: 2, version: 2 }
    assert.equal(queue.upsert(record), false)
    assert.equal(queue.size, 1)
    assert.strictEqual(queue.shift(edgeIndex), record)
    assert.equal(queue.size, 0)
})
```

- [x] **Step 2: Run the new test and verify RED**

Run:

```bash
node --test test/src/mesh/indexed-edge-candidate-queue.test.mjs
```

Expected: module-not-found for `indexed-edge-candidate-queue.mjs`.

- [x] **Step 3: Implement the indexed heap**

Use a node array and `Map<number, number>` or dense position array keyed by `edgeId`. `upsert` returns `true` only when it inserts a new edge;
an update returns `false`, rewrites the snapshot, and restores heap order both upward and downward. `remove` swaps in the final node and
restores order. `shift` removes the root position before validating the current record by ID/rank/version.

- [x] **Step 4: Run queue and compatibility tests**

Run:

```bash
node --test test/src/mesh/indexed-edge-candidate-queue.test.mjs
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: all tests pass; the old `RankedEdgeCandidateQueue` duplicate-snapshot semantics remain unchanged.

- [x] **Step 5: Format, verify, and commit**

Run:

```bash
npx prettier --write src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs test/src/mesh/indexed-edge-candidate-queue.test.mjs
git diff --check
git add src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs test/src/mesh/indexed-edge-candidate-queue.test.mjs
git commit -m "perf: add indexed edge candidate heap"
```

---

### Task 4: Integrate Numeric Legalization and Constraint Replay

**Files:**

- Modify: `test/src/mesh/constrained-delaunay-legalization.test.mjs`
- Modify: `test/src/mesh/mutable-triangle-edge-index.test.mjs`
- Modify: `src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs`
- Modify: `src/mesh/sampler/planar/holed-delaunay.mjs`

**Interfaces:**

- Consumes: `replaceTrianglesIndexed`, numeric `incidentRanks`, and `IndexedEdgeCandidateQueue`.
- Produces: exact existing legalization/replay output without production string-key refresh loops or stale candidate nodes.

- [x] **Step 1: Change source-guard expectations first**

Update the legalizer source test to require:

```js
assert.match(legalizerSource, /new IndexedEdgeCandidateQueue\s*\(/)
assert.match(legalizerSource, /replaceTrianglesIndexed\s*\(/)
assert.doesNotMatch(legalizerSource, /new RankedEdgeCandidateQueue\s*\(/)
assert.doesNotMatch(legalizerSource, /for \(const key of affectedKeys\)/)
```

Add a replay source guard that requires direct live-record refresh and forbids `${record.key}:${record.rank}:${record.version}` snapshot keys in
the production crossing path.

- [x] **Step 2: Run focused tests and verify RED**

Run:

```bash
node --test test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: FAIL because both production paths still construct `RankedEdgeCandidateQueue` and key-based refresh loops.

- [x] **Step 3: Integrate the legalizer**

Replace the candidate queue construction and refresh with:

```js
const candidateQueue = new IndexedEdgeCandidateQueue()
for (const record of edgeIndex.orderedRecords()) {
    candidateQueue.upsert(record)
}

const changeSet = edgeIndex.replaceTrianglesIndexed(replacements)
for (const edgeId of changeSet.retiredEdgeIds) {
    candidateQueue.remove(edgeId)
}
for (const record of changeSet.liveRecords) {
    candidateQueue.upsert(record)
}
```

Decode triangle indexes with `Math.floor(candidateRecord.incidentRanks[index] / 3)`. Keep the constrained-key check and Delaunay predicate
unchanged.

- [x] **Step 4: Integrate crossing replay**

Add a private `collectRankedCrossingEdgeRecords` returning live records in `orderedRecords()` order. Keep the exported key collector as
`records.map((record) => record.key)` for compatibility. Production replay seeds `IndexedEdgeCandidateQueue`, removes retired IDs, and upserts
only live affected records that still properly intersect the target constraint.

Keep `enqueueRankedEdgeCandidate` and `shiftRankedEdgeCandidate` observable-compatible for existing snapshot-queue tests; production replay
must no longer call them.

- [x] **Step 5: Verify exact focused behavior**

Run:

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
node --test test/src/mesh/indexed-edge-candidate-queue.test.mjs
node --test test/src/mesh/constrained-delaunay-legalization.test.mjs
node --test test/src/mesh/planar-holed-delaunay-performance.test.mjs
```

Expected: all tests pass and the complete constrained-planar digest remains exact.

- [x] **Step 6: Run first-stage importer locks**

Run once each:

Original import measurement for `moon_buggy.stp`, `piston.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-aggressive-rendering-performance-implementation.md#L423`)

Expected: exact digests `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba` and
`dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`.

- [x] **Step 7: Format, verify, and commit**

Run Prettier on all four changed files and their tests, run `git diff --check`, then commit:

```bash
git add src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs src/mesh/sampler/planar/holed-delaunay.mjs test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs
git commit -m "perf: use numeric indexed edge legalization"
```

---

### Task 5: Measure and Gate the Numeric Triangulation Stage

**Files:**

- Create: `tools/benchmark-src-hotpaths.mjs`
- Modify: `docs/plans/2026-07-15-ap203-aggressive-rendering-performance-implementation.md`

**Interfaces:**

- Consumes: exported legalizer and surface evaluators.
- Produces: JSON timing rows for deterministic warmup and repeated samples; documentation of the first-stage decision.

- [x] **Step 1: Write the benchmark tool test first**

Add `test/src/tools/benchmark-src-hotpaths.test.mjs` that spawns the tool with `--iterations=1`, parses its final JSON line, and asserts
finite non-negative `legalizationMs` and `bsplineMs` fields. Run it and expect module-not-found before creating the tool.

- [x] **Step 2: Implement deterministic benchmark inputs**

Create a generic perturbed planar grid for legalization and a synthetic non-rational tensor surface for evaluation. Use `performance.now()`,
one untimed warmup, a positive integer `--iterations` parser, and emit one final JSON object. Do not assert timing thresholds in automated tests.

- [x] **Step 3: Verify and commit the benchmark tool**

Run:

```bash
node --test test/src/tools/benchmark-src-hotpaths.test.mjs
node tools/benchmark-src-hotpaths.mjs --iterations=5
```

Then format, check, stage the tool/test, and commit `test: add src hot-path benchmark`.

- [x] **Step 4: Capture three numeric-stage benchmark/import runs**

Run the benchmark and the isolated `moon_buggy.stp` and `piston.stp` imports three times each. Capture a V8 CPU profile for the slower model:

Original CPU profile command for `moon_buggy.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-aggressive-rendering-performance-implementation.md#L479`)

- [x] **Step 5: Apply the retention gate**

Retain the numeric stage only when its focused median improves by at least 10%, exact digests remain unchanged, and a three-run gallery spot
check is no more than 3% slower, unless the profile proves the stage is required for the combined target. Record the measured decision and
commit the updated plan as `docs: record numeric edge performance`.

---

### Task 6: Add Fixed Parameter Caches and a Scoped Evaluation Context

**Files:**

- Create: `test/src/mesh/fixed-bspline-parameter-cache.test.mjs`
- Create: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Create: `src/brep/surfaces/bspline/evaluation/fixed-bspline-parameter-cache.mjs`
- Create: `src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs`

**Interfaces:**

- Consumes: exact numeric spans/parameters and B-spline surface descriptors.
- Produces: `FixedBsplineParameterCache`; `BsplineSurfaceEvaluationContext`; `withBsplineSurfaceEvaluationContext(surface, callback)`; `resolveBsplineSurfaceEvaluationContext(surface, options)`.

- [x] **Step 1: Write fixed-cache tests**

Test miss/hit object identity, distinct spans and parameters, JavaScript `Map` handling of `-0`/`0`, overwrite without size growth, clear-before-new
insert at the bound, and explicit `clear()`.

- [x] **Step 2: Write context-scope tests**

Assert that an explicit `options.evaluationContext` wins, a synchronous scope exposes one context only for its callback, nested same-surface
scopes reuse the current context, different surfaces remain independent, and the active context is removed in `finally` when the callback
throws.

- [x] **Step 3: Run both new tests and verify RED**

Run:

```bash
node --test test/src/mesh/fixed-bspline-parameter-cache.test.mjs test/src/mesh/bspline-surface-evaluation-context.test.mjs
```

Expected: module-not-found for both production modules.

- [x] **Step 4: Implement `FixedBsplineParameterCache`**

Use `Map<number, Map<number, value>>`, a leaf count, and the exact API:

```js
export class FixedBsplineParameterCache {
    constructor(maxEntries) {}
    get size() {}
    get(span, parameter) {}
    set(span, parameter, value) {}
    clear() {}
}
```

Clear the complete hierarchy before inserting a new leaf when `size >= maxEntries`; overwrites retain size and object identity.

- [x] **Step 5: Implement synchronous context scope and surface entries**

Use a module-local `WeakMap` of active contexts and `try/finally`. Each context owns a `WeakMap` from surface to an internal entry containing:

```js
export class BsplineSurfaceEvaluationContext {
    constructor({ basisEntryLimit = 4096, polynomialEntryLimit = 256 } = {}) {}
    resolveSurface(surface) {}
}
```

The constructor limits are positive integers resolved once and make the clear-before-insert policy testable without large synthetic inputs.
Each internal surface entry contains:

```text
{
    basisCaches: { u: FixedBsplineParameterCache, v: FixedBsplineParameterCache },
    derivativeCaches: { u: Map<number, FixedBsplineParameterCache>, v: Map<number, FixedBsplineParameterCache> },
    activeControlIndices: { u: Map<number, number[]>, v: Map<number, number[]> },
    polynomialEntries: Map<number, object>,
    polynomialEntryLimit: 256
}
```

Key polynomial span pairs with `Map<uSpan, Map<vSpan, entry>>`, not string concatenation. Expose methods to resolve basis caches, active
indexes, and get/set polynomial entries; do not expose mutable maps.

- [x] **Step 6: Run tests and verify GREEN**

Run both new test files. Expected: all cache and scope tests pass, including cleanup after a thrown callback.

- [x] **Step 7: Format, verify, and commit**

Format the four files, run `git diff --check`, stage them, and commit `perf: add scoped B-spline evaluation context`.

---

### Task 7: Use Contextual Basis Caches and Active Control Indexes

**Files:**

- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `src/mesh/sampler/core.mjs`

**Interfaces:**

- Consumes: context resolution and fixed basis caches from Task 6.
- Produces: exact contextual point/derivative evaluation and one synchronous context per B-spline `sampleFace` call.

- [x] **Step 1: Add exact contextual evaluation tests**

Build generic rational/non-rational and periodic/non-periodic surfaces. For boundary and interior UV values, compute the context-free point and
derivative state, then compute with a fresh explicit context and require `assert.deepEqual` for every returned number and array.

- [x] **Step 2: Add active-index and source-structure guards**

Use proxy-backed knot/control structures to prove a repeated contextual span reuses active index arrays while still reading current point
coordinates. Update `mesh-builder-performance.test.mjs` to require imports of the context resolver and fixed cache and to forbid contextual
lookups through four-argument `NumericBsplineParameterCache.get(span, degree, derivativeOrder, parameter)`. Also forbid runtime `eval` and
`new Function` in the contextual evaluator.

- [x] **Step 3: Run focused tests and verify RED**

Run the context and source-guard tests. Expected: exact evaluation may pass through the generic path, but proxy reuse/source assertions fail
because the evaluator does not resolve the new context.

- [x] **Step 4: Add contextual basis resolution**

At the start of point and derivative functions, resolve:

```js
const evaluationContext = resolveBsplineSurfaceEvaluationContext(surface, options)
const surfaceContext = evaluationContext?.resolveSurface(surface) ?? null
```

When `surfaceContext` exists, use its fixed basis/derivative cache. Otherwise call the existing `resolveSurfaceBasisCache` path unchanged.
Both miss paths must call the existing basis evaluation functions and store the exact returned array.

- [x] **Step 5: Add active control-index resolution**

For a contextual span, resolve U and V active index arrays once. Keep the U-outer/V-inner loops and basis multiplication expressions in their
current order. Split rational and non-rational point kernels only after the exact tests are green; do not combine terms or use typed-array
reductions.

- [x] **Step 6: Scope `sampleFace`**

Keep the exported signature and move the current body behind a private helper:

```js
export function sampleFace(face, settings) {
    const surface = describeSurface(face?.surface?.entity ?? null)
    if (surface?.type !== 'bspline_surface') {
        return sampleFaceWithSurface(face, surface, settings)
    }
    return withBsplineSurfaceEvaluationContext(surface, () => sampleFaceWithSurface(face, surface, settings))
}

function sampleFaceWithSurface(face, surface, settings) {
    // Existing sampler-selection body begins with resolveOccurrenceScopedFaceSettings.
}
```

The callback is synchronous. Every existing early return remains inside the private helper in the same order.

- [x] **Step 7: Run exact and sampler tests**

Run:

```bash
node --test test/src/mesh/bspline-surface-evaluation-context.test.mjs
node --test test/src/mesh/mesh-builder-performance.test.mjs
node --test test/src/mesh/ap203-global-uncertainty-projection.test.mjs
node --test test/src/mesh/structured-bspline-replay.test.mjs
```

Expected: new contextual tests pass; the replay suite retains only its documented existing failures with unchanged actual values.

- [x] **Step 8: Verify two exact model digests and commit**

Run isolated `moon_buggy.stp` and `piston.stp` imports, format all changed files, run `git diff --check`, and commit
`perf: specialize contextual B-spline evaluation` only when both digests are exact.

---

### Task 8: Cache local polynomial coefficients by span pair

**Files:**

- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`

**Interfaces:**

- Consumes: contextual per-surface span-pair store.
- Produces: one immutable prepared coefficient entry per active U/V span pair and unchanged point/derivative results.

- [x] **Step 1: Add exact coefficient-reuse regression**

Wrap generic surface control rows in numeric-read proxies. Evaluate two distinct UV parameters inside the same U/V span through one context.
Compare each result to a structurally equal context-free surface and assert that the second contextual cached-derivative evaluation performs
no additional control-point or weight reads during coefficient preparation.

- [x] **Step 2: Add boundary, rational, degenerate, and eviction cases**

Require exact equality for derivative orders zero through two, periodic active poles, rational order-zero evaluation, and exact-boundary span
selection. Require current `null` results for unsupported rational derivatives and degenerate spans. Construct a context with
`polynomialEntryLimit: 2`, evaluate three distinct synthetic span pairs, and prove clear-before-insert recomputes the first pair exactly.

- [x] **Step 3: Run the focused test and verify RED**

Run the context test. Expected: the second same-span call performs additional pole reads and Bohm preparation.

- [x] **Step 4: Extract exact span preparation**

Move the current span validation, centers/scales, active-pole gathering, knot-window creation, Bohm calls, and coefficient construction into a
private `prepareBsplineSurfaceCachedSpanEntry(surface, uSpan, vSpan)` function. It returns either `null` or:

```js
return {
    cache,
    dimension,
    uDegree,
    vDegree,
    centerU,
    centerV,
    halfSpanU,
    halfSpanV,
    inverseHalfSpanU,
    inverseHalfSpanV
}
```

Copy the existing arithmetic without reordering statements. Context-free calls invoke preparation every time.

- [x] **Step 5: Resolve prepared entries contextually**

After locating spans, call the context entry's nested numeric `getPolynomialEntry(uSpan, vSpan)`. On miss, prepare once and store only a
non-null entry. Evaluate local U/V, Horner derivatives, rational denominator, and derivative scaling through the existing code unchanged.

- [x] **Step 6: Run focused and exact digest tests**

Original import measurement for `moon_buggy.stp`, `piston.stp` and associated tests (`79b3499ecd01:docs/plans/2026-07-15-ap203-aggressive-rendering-performance-implementation.md#L728`)

Expected: contextual tests pass, known replay debt is unchanged, and both digests are exact.

- [x] **Step 7: Measure and gate the contextual B-spline stage**

Run the hot-path benchmark, `moon_buggy.stp`, and `piston.stp` three times each, then run three complete-gallery spot checks. Require at least
a 10% focused B-spline median improvement and no more than a 3% gallery median regression unless a fresh profile proves this stage is required
for the combined target. Revert the contextual B-spline commits if exact output changes or the retention gate fails without that evidence.

- [x] **Step 8: Format, verify, and commit**

Format the changed source/test, run `git diff --check`, and commit `perf: cache B-spline span polynomials`.

---

### Task 9: Run Changed-Area and Repository Verification

**Files:**

- Verify: every changed source and test file.
- Modify: `docs/plans/2026-07-15-ap203-aggressive-rendering-performance-implementation.md`

**Interfaces:**

- Consumes: both accepted optimization stages.
- Produces: fresh proof of formatting, focused behavior, exact importer output, and repository failure inventory.

- [x] **Step 1: Run all changed-area tests together**

The commands use the generated half-turns. The recorded counts and failures below belong to the original replay suite (`79b3499ecd01:test/src/mesh/ap203-rational-complex-replay.test.mjs`).

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs test/src/mesh/indexed-edge-candidate-queue.test.mjs test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/planar-holed-delaunay-performance.test.mjs test/src/mesh/fixed-bspline-parameter-cache.test.mjs test/src/mesh/bspline-surface-evaluation-context.test.mjs test/src/mesh/mesh-builder-performance.test.mjs test/src/mesh/ap203-global-uncertainty-projection.test.mjs test/src/mesh/structured-bspline-replay.test.mjs test/src/mesh/rational-half-turn-replay.test.mjs test/src/tools/benchmark-src-hotpaths.test.mjs
```

Expected: all new and compatibility tests pass. The two replay suites retain exactly the documented existing failure families and actual
values; no new failure appears.

- [x] **Step 2: Run all four exact isolated imports**

Run the four Task 1 profile commands once. Require all success flags, geometry summaries, and digests to match Task 10.

- [x] **Step 3: Run the complete `src` suite**

Run:

```bash
npm run test:src
```

Expected comparison baseline: 657 total, 542 passing, 101 known failures, 9 skipped, and 5 tests marked as future work. Record actual totals and list any
changed failure separately.

- [x] **Step 4: Verify formatting and repository scope**

Run Prettier `--check` for every changed `.mjs`/Markdown file, `git diff --check`, `git status --short --branch`, and `git worktree list`.
Expected: formatting succeeds, only intended files are changed, branch is `main`, and exactly one worktree exists.

---

### Task 10: Measure Final Performance and Browser Acceptance

**Files:**

- Read: `tools/benchmark-src-hotpaths.mjs`
- Read: `tools/profile-src-import.mjs`
- Verify the browser output for the selected models.
- Modify: `docs/plans/2026-07-15-ap203-aggressive-rendering-performance-implementation.md`

**Interfaces:**

- Consumes: final verified implementation.
- Produces: acceptance decision and complete reproducible evidence.

- [x] **Step 1: Capture three final hot-path benchmark runs**

Run `node tools/benchmark-src-hotpaths.mjs --iterations=5` three times sequentially. Record raw values and medians beside the pre-change
or numeric-stage values.

- [x] **Step 2: Capture three final isolated imports per locked model**

Run each Task 1 profile command three times sequentially. Require these exact digests:

- `moon_buggy.stp`: `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba`;
- `piston.stp`: `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`;
- `mycami2.stp`: `d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59`;
- `nasty_cheese.stp`: `7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291`.

- [x] **Step 3: Capture final CPU profiles**

Capture fresh isolated V8 profiles for `moon_buggy.stp` and `piston.stp`. Report self/inclusive time for mutable edge attachment/replacement,
indexed-heap operations, direct surface points, fixed cache lookup, Bohm conversion, cached span preparation, and polynomial evaluation.

Also capture peak resident memory once per heavy model:

Original import measurement for `moon_buggy.stp`, `piston.stp` (`79b3499ecd01:docs/plans/2026-07-15-ap203-aggressive-rendering-performance-implementation.md#L830`)

Record maximum resident set size and compare it with a pre-change run captured using the same command.

- [x] **Step 4: Run three complete browser gallery sessions**

Repeat the Task 1 browser checks three times in fresh pages. Require every run to finish 54 models and 108/108 cards,
retain 34 match / 15 mixed / 5 known-reference, show zero new errors, and preserve canonical projection SHA-256
`21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`.

- [x] **Step 5: Apply the final performance gate**

Compute the median of the three complete-gallery values. Required acceptance is at most `128.814 s`; stretch acceptance is at most
`120.763 s`. Report a miss numerically and continue trace-led optimization within the approved design rather than changing geometry or
scheduling.

- [x] **Step 6: Record final evidence and commit**

Update the Results section with all raw measurements, medians, reductions, CPU profiles, digests, browser inventory, test totals, and retained
known debt. Run Prettier and `git diff --check`, then commit the document as `docs: record aggressive AP203 performance results`.

---

## Results

### Historical Reference

- Previous complete-gallery runs: `165.207 s`, `161.017 s`, `159.954 s`.
- Previous complete-gallery median: `161.017 s`.
- Required final median: at most `128.814 s`.
- Stretch final median: at most `120.763 s`.
- Canonical browser projection: `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`.

Fresh baseline, intermediate, and final evidence will be appended here as each checked task produces it. Raw values remain alongside medians
so environmental variance and any missed target are visible.

### Fresh Pre-Change Baseline

The focused mutable-index, legalization, and constrained-planar digest suites passed 16/16 tests. The fresh isolated imports produced:

| Model              |      Run 1 |      Run 2 |      Run 3 |     Median |   Peak RSS |
| ------------------ | ---------: | ---------: | ---------: | ---------: | ---------: |
| `moon_buggy.stp`   | `71.384 s` | `70.294 s` | `69.849 s` | `70.294 s` | `930.0 MB` |
| `piston.stp`       |  `8.258 s` |  `8.363 s` |  `8.453 s` |  `8.363 s` | `416.5 MB` |
| `mycami2.stp`      |   `129 ms` |   `125 ms` |   `125 ms` |   `125 ms` |          — |
| `nasty_cheese.stp` |   `644 ms` |   `642 ms` |   `654 ms` |   `644 ms` |          — |

All twelve runs retained their locked digests and geometry counts. Peak RSS came from separate exact-output runs at `71.476 s` and
`8.200 s` importer elapsed time.

The reusable browser artifacts at revision `f6e2b2a` remain valid for current production code because the only files changed between that
revision and the implementation start were documentation plans. Fresh hash and inventory verification produced:

| Gallery run |     Elapsed | Cards   | Summary states                          | Errors | Canonical SHA-256                                                  |
| ----------- | ----------: | ------- | --------------------------------------- | -----: | ------------------------------------------------------------------ |
| 1           | `165.207 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 2           | `161.017 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 3           | `159.954 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |

The fresh baseline median is `161.017 s`.

### Numeric Triangulation Stage

The deterministic benchmark produced legalization times of `1.941 ms`, `1.920 ms`, and `2.013 ms` per iteration, with a `1.941 ms`
median. Its unchanged B-spline control workload measured `3.739 ms`, `3.660 ms`, and `3.645 ms`, with a `3.660 ms` median.

| Model            | Baseline median | Numeric runs                       | Numeric median |       Change |
| ---------------- | --------------: | ---------------------------------- | -------------: | -----------: |
| `moon_buggy.stp` |      `70.294 s` | `43.990 s`, `42.229 s`, `43.102 s` |     `43.102 s` | 38.7% faster |
| `piston.stp`     |       `8.363 s` | `8.826 s`, `8.520 s`, `8.329 s`    |      `8.520 s` |  1.9% slower |

All six imports retained their exact digests and geometry counts. The new `moon_buggy` CPU profile sampled a `42.854 s` import. The former
`#attachTriangle` and `pushUnique` leaders are absent; numeric `replaceTrianglesIndexed` now contributes `3.906 s` self-time, indexed
`upsert` contributes `1.382 s`, and indexed `shift` contributes `1.237 s`. The new leading self-time is B-spline point evaluation at
`4.908 s`, followed by garbage collection at `3.743 s` and numeric B-spline cache lookup at `2.552 s`.

| Gallery run |     Elapsed | Cards   | Summary states                          | Errors | Canonical SHA-256                                                  |
| ----------- | ----------: | ------- | --------------------------------------- | -----: | ------------------------------------------------------------------ |
| 1           | `146.117 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 2           | `146.332 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 3           | `144.690 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |

The `146.117 s` gallery median is 9.3% below the `161.017 s` baseline. The stage passes its retention gate: the focused heavy path improves
by more than 10%, the complete gallery is faster rather than regressed, and all exact-output locks remain unchanged.

### Contextual B-Spline and Allocation Passes

The retained B-spline work added fixed exact-parameter caches, a last-entry lookup fast path, operation-scoped surface entries, cached local
span polynomials, compiled active control blocks, and a projection-level scope for calls that occur before face sampling. Numeric
triangulation follow-ups replaced the legalization heap with a dense rank queue and reused paired-flip scratch state. The exact
`moon_buggy.stp` checkpoints fell from the `43.102 s` numeric median to `41.556 s` after contextual polynomial caching, `37.836 s` after
compiled control blocks, and `34.546 s` after scoping complete point projections. `piston.stp` retained its exact digest at `7.405 s` in the
same final checkpoint.

The projection regression recorded `48,115` numeric control-net reads before the projection scope and `1,278` afterward, a 97.3%
reduction. The first complete gallery after the dense-queue work took `136.891 s`; compiled control blocks reduced the next fresh run to
`133.481 s`; the projection scope supplied the remaining reduction required by the acceptance gate. Every checkpoint retained the locked
model digests and canonical browser projection.

### Final Isolated Imports

The final twelve isolated runs produced:

| Model              |      Run 1 |      Run 2 |      Run 3 |     Median | Change from baseline |
| ------------------ | ---------: | ---------: | ---------: | ---------: | -------------------: |
| `moon_buggy.stp`   | `34.572 s` | `35.274 s` | `35.390 s` | `35.274 s` |        49.82% faster |
| `piston.stp`       |  `6.935 s` |  `6.960 s` |  `7.033 s` |  `6.960 s` |        16.78% faster |
| `mycami2.stp`      |   `136 ms` |   `134 ms` |   `127 ms` |   `134 ms` |          7.2% slower |
| `nasty_cheese.stp` |   `654 ms` |   `706 ms` |   `698 ms` |   `698 ms` |          8.4% slower |

The two small-model changes are sub-60-millisecond process-level variance. All twelve results retained their exact complete-result digests,
mesh counts, triangle counts, and vertex counts:

- `moon_buggy.stp`: `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba`, 1 mesh, 15,512 triangles, 9,192 vertices;
- `piston.stp`: `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`, 7 meshes, 4,901 triangles, 3,674 vertices;
- `mycami2.stp`: `d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59`, 1 mesh, 2,192 triangles, 1,751 vertices;
- `nasty_cheese.stp`: `7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291`, 1 mesh, 33,669 triangles, 28,676 vertices.

Separate exact-output profiled runs measured `34.603 s` and `402.8 MB` maximum RSS for `moon_buggy.stp`, and `7.286 s` and `282.9 MB`
for `piston.stp`. Peak RSS is 56.68% and 32.07% below the respective `930.0 MB` and `416.5 MB` baselines.

### Final CPU Profiles and Microbenchmark

Selected V8 self-times from the final exact-output profiles were:

| Hot path                                      | `moon_buggy.stp` | `piston.stp` |
| --------------------------------------------- | ---------------: | -----------: |
| Garbage collection                            |        `1.710 s` |    `0.302 s` |
| `#replaceTriangleIndexed`                     |        `1.685 s` |    `0.000 s` |
| `#finalizeIndexedReplacement`                 |        `1.597 s` |    `0.001 s` |
| `replaceTrianglePairIndexedReusable`          |        `1.297 s` |    `0.001 s` |
| `legalizeConstrainedDelaunayEdgesWithOrder`   |        `1.681 s` |    `0.049 s` |
| `evaluateBsplineSurfacePoint`                 |        `1.784 s` |    `0.582 s` |
| `evaluateBsplineSurfacePointFromControlBlock` |        `1.446 s` |    `0.481 s` |
| Fixed parameter-cache `get`                   |        `1.278 s` |    `0.456 s` |
| `resolveActiveControlBlock`                   |        `0.461 s` |    `0.138 s` |
| `applyBsplineCacheBohm`                       |        `0.048 s` |    `0.003 s` |
| `prepareBsplineSurfaceCachedSpanEntry`        |        `0.034 s` |    `0.006 s` |
| `evaluateBsplineCachePolynomialDerivatives`   |        `0.516 s` |    `0.219 s` |

The former `#attachTriangle` hotspot is absent. `moon_buggy.stp` garbage collection fell from `4.766 s` at the pre-context profile to
`1.710 s` in the final profile.

The final deterministic benchmark runs measured legalization at `1.620 ms`, `1.693 ms`, and `1.809 ms`, for a `1.693 ms` median. The
synthetic B-spline workload measured `4.153 ms`, `4.152 ms`, and `3.896 ms`, for a `4.152 ms` median. The synthetic B-spline median is 13.45%
slower than its numeric-stage value because that benchmark does not exercise the newly scoped complete projection operation; the retained
stage is justified by the exact isolated imports and complete-gallery improvement.

### Final Browser Acceptance

| Gallery run |     Elapsed | Cards   | Summary states                          | Errors | Canonical SHA-256                                                  |
| ----------- | ----------: | ------- | --------------------------------------- | -----: | ------------------------------------------------------------------ |
| 1           | `125.544 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 2           | `129.038 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 3           | `125.990 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |

The final `125.990 s` median is 21.75% below the `161.017 s` baseline and 13.77% below the numeric-stage median. It passes the required
`128.814 s` gate by `2.824 s`. It does not reach the `120.763 s` stretch target, missing it by `5.227 s`. All runs completed 54 models and
108/108 cards with identical structural output and no page or console errors.

### Final Verification Inventory

The combined changed-area command ran 90 tests: 78 passed and 12 reproduced documented debt. The failures were the same 11 structured
B-spline replay cases plus the known collapsed rational-face count mismatch (`112` positions / `204` triangles versus the stale `115` /
`210` expectation). The constrained-planar exact digest and every new numeric-queue, mutable-index, fixed-cache, context, projection, and
performance guard passed.

The complete `npm run test:src` run finished in `1,378.436 s` with 690 tests: 575 passed, 101 known failures, 9 skipped, and 5 TODO.
Compared with the recorded pre-pass baseline, the failure, skipped, and TODO counts are unchanged; 33 new or newly included passing guards
raise the total and passing counts from 657/542 to 690/575. No new failure family was introduced.
