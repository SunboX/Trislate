# Replay And Triangle-Index Rendering Performance Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

See the [design for replay and triangle indexing](2026-07-15-replay-index-rendering-performance-design.md).

**Goal:** Reduce the locked `moon_buggy.stp` and `ph4m3-st.stp` medians by at least 8% and bring the complete AP203 gallery median to
`113.391 s` or less without changing serialized importer output.

**Architecture:** Defer triangle adjacency until the one branch that consumes it, add a module-local numeric replay-link index while retaining
the existing replay-state maps, remove transient arrays from replay triangle attachment, and specialize the fixed two-triangle legalization
replacement. Every stage retains the existing generic behavior as its reference or fallback and has its own correctness and timing gate.

**Tech Stack:** JavaScript ESM, Node.js test runner, module-local `WeakMap` acceleration state, V8 CPU profiles, browser module workers and paired browser renderings.

## Global Constraints

- Work directly on the current `main` checkout even when it is dirty.
- Do not create a branch or Git worktree.
- Keep exactly one current checkout in `git worktree list`.
- Keep the current compare-import pool width and two total mesh lanes per active import.
- Do not increase the browser worker or memory ceiling.
- Do not change tolerances, numeric predicates, sampling, subdivision, topology decisions, triangle ordering, or rendering quality.
- Preserve link IDs, triangle IDs, deleted-link reuse, packed-map export order, incident ranks, record versions, and candidate-queue behavior.
- Production behavior must be structural and universal; never inspect fixture names, paths, labels, coordinates, or project identifiers.
- Add JSDoc to every new function and method.
- Use 4-space indentation, single quotes, no semicolons, no trailing commas, and a 140-column print width.
- Run `npm run test:src` before completion; inherited failures may remain, but the failure, skip, and TODO inventories must not increase.
- Retain an optimization only when exact output is unchanged and repeated complete-import measurements improve.
- Do not bump the package from `0.0.30` until every correctness and performance gate passes.

## File Structure

- Create `src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs`: derived numeric endpoint-to-link-ID
  lookup stored outside replay-state objects.
- Create `test/src/mesh/replay-state-link-index.test.mjs`: authoritative-map repair, deletion, ID reuse, bulk construction, and state-shape
  tests.
- Create `test/src/tools/benchmark-src-hotpaths.test.mjs`: benchmark-output contract for the missing-point insertion probe.
- Modify `src/mesh/sampler/bspline/polygons/boundary-triangles.mjs`: lazy adjacency and empty
  replay-state index initialization.
- Modify `src/mesh/sampler/bspline/polygons/cavity-replay.mjs`: numeric link lookup and
  allocation-light triangle attachment.
- Modify `src/mesh/sampler/bspline/polygons/link-replay.mjs`: unregister deleted links.
- Modify `src/mesh/sampler/bspline/polygons/interior-insertion.mjs`: rebuild
  derived lookup state after clone and remap.
- Modify `src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs`: fixed-size paired replacement and generic fallback.
- Modify `test/src/mesh/constrained-delaunay-legalization.test.mjs`: lazy-adjacency source contract.
- Modify `test/src/mesh/mutable-triangle-edge-index.test.mjs`: paired fast-path equivalence and fallback coverage.
- Modify `tools/benchmark-src-hotpaths.mjs`: deterministic missing-point insertion timing.
- Modify `package.json` and `package-lock.json`: release version `0.0.31`, only after all gates pass.
- Modify this plan after execution: append exact test totals, timings, digests, CPU attribution, gallery results, and retained/reverted stages.

---

### Task 1: Defer Full Adjacency Until An Edge Touch

**Files:**

- Modify: `src/mesh/sampler/bspline/polygons/boundary-triangles.mjs:882-1014`
- Modify: `test/src/mesh/constrained-delaunay-legalization.test.mjs`
- Modify: `tools/benchmark-src-hotpaths.mjs`
- Create: `test/src/tools/benchmark-src-hotpaths.test.mjs`

**Interfaces:**

- Consumes: `insertPointIntoConstrainedTriangulationWithOrder(positions, triangles, triangleOrders, pointIndex, constrainedEdges,
nextTriangleOrder)` and `buildTriangleEdgeAdjacency(triangles)`.
- Produces: unchanged insertion results, with adjacency constructed only inside `touchedEdges.length === 1`; benchmark JSON adds
  `missingPointInsertionMs` and `missingPointInsertionChecksum`.

- [x] **Step 1: Write the failing lazy-adjacency source test**

Append this test to `test/src/mesh/constrained-delaunay-legalization.test.mjs`:

```js
test('builds point-insertion adjacency only after detecting one touched edge', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'),
        'utf8'
    )
    const startIndex = source.indexOf('export function insertPointIntoConstrainedTriangulationWithOrder')
    const endIndex = source.indexOf('export function insertPointIntoReplayTriangulation', startIndex)

    assert.ok(startIndex >= 0 && endIndex > startIndex, 'Expected the ordered point-insertion function')
    const insertionSource = source.slice(startIndex, endIndex)
    const oneEdgeBranchIndex = insertionSource.indexOf('if (touchedEdges.length === 1)')
    const adjacencyIndex = insertionSource.indexOf('const adjacency = buildTriangleEdgeAdjacency(triangles)')
    const adjacencyReadIndex = insertionSource.indexOf('const adjacentTriangles = adjacency.get(key)')

    assert.ok(oneEdgeBranchIndex >= 0, 'Expected the one-edge insertion branch')
    assert.ok(adjacencyIndex > oneEdgeBranchIndex, 'Adjacency must not be built for ordinary interior or missing-point insertion')
    assert.ok(adjacencyReadIndex > adjacencyIndex, 'Adjacency must be built before the one-edge neighbor lookup')
})
```

- [x] **Step 2: Run the source test and verify RED**

Run:

```bash
node --test --test-name-pattern="builds point-insertion adjacency only" test/src/mesh/constrained-delaunay-legalization.test.mjs
```

Expected: FAIL because the current adjacency declaration appears before the `touchedEdges.length === 1` branch.

- [x] **Step 3: Move adjacency construction into the consuming branch**

Delete the declaration before the triangle loop and add it after the constrained-edge early return:

```js
if (touchedEdges.length === 1) {
    const [firstIndex, secondIndex] = touchedEdges[0]
    const key = edgeKey(firstIndex, secondIndex)
    if (constrainedEdges.has(key)) {
        return {
            triangles,
            triangleOrders,
            nextTriangleOrder
        }
    }

    const adjacency = buildTriangleEdgeAdjacency(triangles)
    const adjacentTriangles = adjacency.get(key) ?? []
    // Continue with the existing neighbor lookup and edge split.
}
```

Do not change any surrounding containment, touched-edge, neighbor, legalization, or return logic.

- [x] **Step 4: Add a deterministic missing-point timing probe**

Import the insertion function in `tools/benchmark-src-hotpaths.mjs`:

```js
import { insertPointIntoConstrainedTriangulationWithOrder } from '../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
```

Add these functions before `measureOperation`:

```js
/**
 * Creates many disconnected triangles plus one point outside every triangle.
 *
 * @param {number} triangleCount Number of disconnected triangles.
 * @returns {{positions: number[][], triangles: number[][], triangleOrders: number[], pointIndex: number}} Benchmark input.
 */
function createMissingPointInsertionInput(triangleCount) {
    const positions = []
    const triangles = []
    for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
        const firstIndex = positions.length
        const offset = triangleIndex * 3
        positions.push([offset, 0], [offset + 1, 0], [offset, 1])
        triangles.push([firstIndex, firstIndex + 1, firstIndex + 2])
    }
    const pointIndex = positions.length
    positions.push([-10, -10])
    return {
        positions,
        triangles,
        triangleOrders: triangles.map((unusedTriangle, triangleIndex) => triangleIndex + 1),
        pointIndex
    }
}

/**
 * Runs one missing-point insertion that must not construct full edge adjacency.
 *
 * @param {object} input Missing-point benchmark input.
 * @returns {number} Stable result checksum.
 */
function runMissingPointInsertion(input) {
    const result = insertPointIntoConstrainedTriangulationWithOrder(
        input.positions,
        input.triangles,
        input.triangleOrders,
        input.pointIndex,
        new Set(),
        input.triangleOrders.length + 1
    )
    return result.triangles.length * 31 + result.nextTriangleOrder
}
```

In `main`, create `const missingPointInput = createMissingPointInsertionInput(5000)`, measure it, and add these fields to the JSON object:

```js
const missingPointMetrics = {
    missingPointInsertionMs: missingPointInsertion.milliseconds,
    missingPointInsertionChecksum: missingPointInsertion.checksum
}
```

- [x] **Step 5: Add the benchmark-output contract**

Create `test/src/tools/benchmark-src-hotpaths.test.mjs`:

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

test('hot-path benchmark reports the lazy missing-point insertion probe', async () => {
    const { stdout } = await execFileAsync(process.execPath, ['tools/benchmark-src-hotpaths.mjs', '--iterations=1'], {
        cwd: repoRoot,
        maxBuffer: 1024 * 1024
    })
    const result = JSON.parse(stdout)

    assert.ok(Number.isFinite(result.missingPointInsertionMs) && result.missingPointInsertionMs >= 0)
    assert.equal(result.missingPointInsertionChecksum, 160001)
})
```

- [x] **Step 6: Run focused tests and benchmark**

Run:

```bash
node --test test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/tools/benchmark-src-hotpaths.test.mjs
node tools/benchmark-src-hotpaths.mjs --iterations=5
```

Expected: all tests PASS; benchmark JSON contains finite missing-point timing and checksum `800005` for five measured iterations.

- [x] **Step 7: Run the isolated stage gate**

Run `ph4m3-st.stp` three times:

Original import measurement for `ph4m3-st.stp` (`79b3499ecd01:docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md#L235`)

Expected: every digest is `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d`, with 1 mesh, 4,248 triangles,
and 2,572 vertices. Retain the stage only when its sorted median is below the `14.865 s` baseline.

- [x] **Step 8: Commit the independently winning stage**

```bash
git add src/mesh/sampler/bspline/polygons/boundary-triangles.mjs test/src/mesh/constrained-delaunay-legalization.test.mjs tools/benchmark-src-hotpaths.mjs test/src/tools/benchmark-src-hotpaths.test.mjs
git commit -m "perf: defer unused triangle adjacency"
```

#### Task 1 Results

The lazy-adjacency source test failed before the production move and passed afterward. The combined focused run passed 6/6 tests. The
5,000-triangle missing-point benchmark completed in `0.745 ms` per iteration with checksum `800005` over five measured iterations.

Exact `ph4m3-st.stp` imports completed in `12.745 s`, `12.966 s`, and `13.075 s`, for a `12.966 s` median. All runs retained digest
`dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d`, 1 mesh, 4,248 triangles, and 2,572 vertices. The median is 12.78%
below the `14.865 s` baseline, so the stage is retained.

---

### Task 2: Add A Derived Numeric Replay-Link Index

**Files:**

- Create: `src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs`
- Create: `test/src/mesh/replay-state-link-index.test.mjs`
- Modify: `src/mesh/sampler/bspline/polygons/interior-insertion.mjs`
- Modify: `src/mesh/sampler/bspline/polygons/boundary-triangles.mjs`
- Modify: `src/mesh/sampler/bspline/polygons/cavity-replay.mjs`
- Modify: `src/mesh/sampler/bspline/polygons/link-replay.mjs`

**Interfaces:**

- Produces: `rebuildReplayStateLinkIndex(replayState): void`.
- Produces: `resolveReplayStateLinkId(replayState, firstIndex, secondIndex): number|undefined`.
- Produces: `registerReplayStateLink(replayState, link): void` and `unregisterReplayStateLink(replayState, link): void`.
- Preserves: replay-state own keys and all authoritative `Map` collections.

- [x] **Step 1: Write failing index, repair, and deletion tests**

Create `test/src/mesh/replay-state-link-index.test.mjs`:

```js
import test from 'node:test'
import assert from 'node:assert/strict'

import { edgeKey } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { ensureReplayStateLink } from '../../../src/mesh/sampler/bspline/polygons/cavity-replay.mjs'
import { removeReplayStateLink } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import {
    rebuildReplayStateLinkIndex,
    resolveReplayStateLinkId
} from '../../../src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs'

/**
 * Creates one compatibility-shaped empty replay state.
 *
 * @returns {object} Empty replay state without derived own properties.
 */
function createReplayState() {
    return {
        links: new Map(),
        linkIdsByKey: new Map(),
        nodeLinks: new Map(),
        triangles: new Map(),
        deletedLinkIds: [],
        nextLinkId: 1,
        nextTriangleId: 1,
        computedCircleSelection: null
    }
}

test('indexes replay links numerically without changing the replay-state shape', () => {
    const replayState = createReplayState()
    const expectedKeys = Object.keys(replayState)

    const forwardInfo = ensureReplayStateLink(replayState, 7, 3, false)
    const reverseInfo = ensureReplayStateLink(replayState, 3, 7, true)

    assert.equal(forwardInfo, 1)
    assert.equal(reverseInfo, -1)
    assert.equal(resolveReplayStateLinkId(replayState, 7, 3), 1)
    assert.equal(resolveReplayStateLinkId(replayState, 3, 7), 1)
    assert.equal(replayState.links.get(1).frontier, true)
    assert.deepEqual(Object.keys(replayState), expectedKeys)
})

test('repairs a missing or stale numeric replay-link entry from authoritative maps', () => {
    const replayState = createReplayState()
    replayState.links.set(5, {
        id: 5,
        firstNode: 2,
        lastNode: 9,
        frontier: false,
        triangleIds: []
    })
    replayState.linkIdsByKey.set(edgeKey(2, 9), 5)

    assert.equal(resolveReplayStateLinkId(replayState, 2, 9), 5)
    replayState.links.delete(5)
    replayState.linkIdsByKey.delete(edgeKey(2, 9))
    assert.equal(resolveReplayStateLinkId(replayState, 2, 9), undefined)

    replayState.links.set(6, {
        id: 6,
        firstNode: 2,
        lastNode: 9,
        frontier: false,
        triangleIds: []
    })
    replayState.linkIdsByKey.set(edgeKey(2, 9), 6)
    assert.equal(resolveReplayStateLinkId(replayState, 9, 2), 6)
})

test('unregisters removed links and preserves deleted-id reuse', () => {
    const replayState = createReplayState()
    rebuildReplayStateLinkIndex(replayState)
    const removedId = ensureReplayStateLink(replayState, 0, 1, false)

    removeReplayStateLink(replayState, removedId)
    assert.equal(resolveReplayStateLinkId(replayState, 0, 1), undefined)

    const reusedId = ensureReplayStateLink(replayState, 2, 3, false)
    assert.equal(reusedId, removedId)
    assert.equal(resolveReplayStateLinkId(replayState, 2, 3), removedId)
})
```

- [x] **Step 2: Run the new suite and verify RED**

Run:

```bash
node --test test/src/mesh/replay-state-link-index.test.mjs
```

Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `replay-state-link-index.mjs`.

- [x] **Step 3: Implement the derived index module**

Create `src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs`:

```js
import { edgeKey } from './boundary-constraint-edges.mjs'

const linkIndexesByReplayState = new WeakMap()

/**
 * Returns or creates the derived nested endpoint index for one replay state.
 *
 * @param {object} replayState Replay state.
 * @returns {Map<number, Map<number, number>>} Numeric endpoint index.
 */
function resolveReplayStateLinkIndex(replayState) {
    let linkIndex = linkIndexesByReplayState.get(replayState)
    if (!linkIndex) {
        rebuildReplayStateLinkIndex(replayState)
        linkIndex = linkIndexesByReplayState.get(replayState)
    }
    return linkIndex
}

/**
 * Adds one live link to a supplied derived endpoint index.
 *
 * @param {Map<number, Map<number, number>>} linkIndex Derived endpoint index.
 * @param {{id: number, firstNode: number, lastNode: number}} link Live replay link.
 * @returns {void}
 */
function registerReplayStateLinkInIndex(linkIndex, link) {
    const firstIndex = Math.min(link.firstNode, link.lastNode)
    const secondIndex = Math.max(link.firstNode, link.lastNode)
    let secondIndexEntries = linkIndex.get(firstIndex)
    if (!secondIndexEntries) {
        secondIndexEntries = new Map()
        linkIndex.set(firstIndex, secondIndexEntries)
    }
    secondIndexEntries.set(secondIndex, link.id)
}

/**
 * Rebuilds derived replay-link lookup from authoritative live links.
 *
 * @param {object} replayState Replay state.
 * @returns {void}
 */
export function rebuildReplayStateLinkIndex(replayState) {
    const linkIndex = new Map()
    linkIndexesByReplayState.set(replayState, linkIndex)
    for (const link of replayState?.links?.values?.() ?? []) {
        registerReplayStateLinkInIndex(linkIndex, link)
    }
}

/**
 * Registers one authoritative live replay link in derived lookup.
 *
 * @param {object} replayState Replay state.
 * @param {{id: number, firstNode: number, lastNode: number}} link Live replay link.
 * @returns {void}
 */
export function registerReplayStateLink(replayState, link) {
    registerReplayStateLinkInIndex(resolveReplayStateLinkIndex(replayState), link)
}

/**
 * Unregisters one replay link from derived lookup.
 *
 * @param {object} replayState Replay state.
 * @param {{id: number, firstNode: number, lastNode: number}} link Removed replay link.
 * @returns {void}
 */
export function unregisterReplayStateLink(replayState, link) {
    const linkIndex = resolveReplayStateLinkIndex(replayState)
    const firstIndex = Math.min(link.firstNode, link.lastNode)
    const secondIndex = Math.max(link.firstNode, link.lastNode)
    const secondIndexEntries = linkIndex.get(firstIndex)
    if (secondIndexEntries?.get(secondIndex) !== link.id) {
        return
    }
    secondIndexEntries.delete(secondIndex)
    if (secondIndexEntries.size === 0) {
        linkIndex.delete(firstIndex)
    }
}

/**
 * Resolves one live replay link ID through numeric endpoints and repairs derived lookup on misses.
 *
 * @param {object} replayState Replay state.
 * @param {number} firstIndex First endpoint.
 * @param {number} secondIndex Second endpoint.
 * @returns {number|undefined} Live link ID when present.
 */
export function resolveReplayStateLinkId(replayState, firstIndex, secondIndex) {
    const canonicalFirstIndex = Math.min(firstIndex, secondIndex)
    const canonicalSecondIndex = Math.max(firstIndex, secondIndex)
    const linkIndex = resolveReplayStateLinkIndex(replayState)
    const indexedId = linkIndex.get(canonicalFirstIndex)?.get(canonicalSecondIndex)
    const indexedLink = indexedId === undefined ? undefined : replayState.links.get(indexedId)
    if (
        indexedLink &&
        Math.min(indexedLink.firstNode, indexedLink.lastNode) === canonicalFirstIndex &&
        Math.max(indexedLink.firstNode, indexedLink.lastNode) === canonicalSecondIndex
    ) {
        return indexedId
    }
    if (indexedId !== undefined) {
        unregisterReplayStateLink(replayState, {
            id: indexedId,
            firstNode: canonicalFirstIndex,
            lastNode: canonicalSecondIndex
        })
    }

    const authoritativeId = replayState.linkIdsByKey.get(edgeKey(canonicalFirstIndex, canonicalSecondIndex))
    const authoritativeLink = authoritativeId === undefined ? undefined : replayState.links.get(authoritativeId)
    if (!authoritativeLink) {
        return undefined
    }
    registerReplayStateLinkInIndex(linkIndex, authoritativeLink)
    return authoritativeId
}
```

- [x] **Step 4: Wire link creation and deletion through the index**

In `04-collect-replay-cavity-loop-edges.mjs`, import `rebuildReplayStateLinkIndex`, `registerReplayStateLink`, and
`resolveReplayStateLinkId`. Initialize the new state immediately after its object literal. Replace the string lookup in `ensureReplayStateLink`
with:

```js
const existingId = resolveReplayStateLinkId(replayState, firstIndex, secondIndex)
```

Create the link as a local object, insert it into authoritative collections, then register it:

```js
const link = {
    id: nextLinkId,
    firstNode: firstIndex,
    lastNode: secondIndex,
    frontier: isFrontier,
    triangleIds: []
}
replayState.links.set(nextLinkId, link)
replayState.linkIdsByKey.set(edgeKey(firstIndex, secondIndex), nextLinkId)
registerReplayStateLink(replayState, link)
```

In `05-remove-replay-state-link.mjs`, import `unregisterReplayStateLink` and call it immediately before deleting the authoritative link:

```js
unregisterReplayStateLink(replayState, link)
replayState.links.delete(edgeId)
```

- [x] **Step 5: Rebuild derived state after empty creation, clone, and remap**

In `03-build-replay-boundary-base-triangles.mjs`, import `rebuildReplayStateLinkIndex`, assign the empty object to `replayState`, rebuild it,
and return it from `createEmptyReplayState`.

In `02-insert-interior-points-into-constrained-triangulation.mjs`, import the same function. Change `cloneReplayTriangulationState` to assign
its object to `clonedState`, then:

```js
rebuildReplayStateLinkIndex(clonedState)
return clonedState
```

After `remapReplayStateToCompactedPositions` replaces `links`, `linkIdsByKey`, and `nodeLinks`, add:

```js
rebuildReplayStateLinkIndex(replayState)
```

- [x] **Step 6: Run focused replay tests**

Run:

```bash
node --test test/src/mesh/replay-state-link-index.test.mjs test/src/mesh/structured-bspline-polygon-patches.test.mjs test/src/mesh/structured-bspline-replay.test.mjs
```

Expected: new tests PASS and inherited structured replay expectations remain unchanged.

Result: the six numeric-index tests and the polygon-patch tests pass. The combined 39-test replay run has the same 11 inherited parity failures
already catalogued by the baseline; it introduced no new failure family.

- [x] **Step 7: Run exact `ph4m3-st.stp` before retaining groundwork**

Original import measurement for `ph4m3-st.stp` (`79b3499ecd01:docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md#L571`)

Expected: digest `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d`, 1 mesh, 4,248 triangles, 2,572 vertices.
The numeric-index task may be timing-neutral before Task 3 removes transient triangle arrays, but its sorted median must not regress by more
than 5%.

Result: all three runs retained the exact digest and `1 / 4,248 / 2,572` geometry at `13.221 s`, `13.266 s`, and `13.331 s`. The `13.266 s`
median is 2.3% above Task 1's `12.966 s` median and 10.8% below the `14.865 s` locked baseline, so it passes the 5% retention gate.

- [x] **Step 8: Commit the numeric replay index**

```bash
git add src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs src/mesh/sampler/bspline/polygons/interior-insertion.mjs src/mesh/sampler/bspline/polygons/boundary-triangles.mjs src/mesh/sampler/bspline/polygons/cavity-replay.mjs src/mesh/sampler/bspline/polygons/link-replay.mjs test/src/mesh/replay-state-link-index.test.mjs
git commit -m "perf: index replay links by numeric endpoints"
```

---

### Task 3: Remove Transient Replay Triangle Arrays

**Files:**

- Modify: `src/mesh/sampler/bspline/polygons/cavity-replay.mjs:625-685`
- Modify: `test/src/mesh/replay-state-link-index.test.mjs`

**Interfaces:**

- Consumes: `ensureReplayStateLink` backed by the numeric endpoint index from Task 2.
- Produces: private scalar primitive `addReplayStateTriangleFromEdgeValues(...): number`; its complete signature is defined in Step 3.
- Preserves: public `addReplayStateTriangleFromNodes` and `addReplayStateTriangleFromEdgeInfos` signatures.

- [x] **Step 1: Add the exact bulk-construction snapshot test**

Extend the new test imports with `createReplayTriangulationState` and `exportReplayStateTriangulation`, then append:

```js
test('bulk replay construction preserves reference link and triangle allocation order', () => {
    const triangles = [
        [0, 1, 2],
        [2, 1, 3],
        [0, 2, 4]
    ]
    const constrainedEdges = new Set([edgeKey(0, 1), edgeKey(1, 3), edgeKey(4, 0)])
    const boundaryEdgeOrder = new Map([
        [edgeKey(4, 0), [4, 0]],
        [edgeKey(0, 1), [0, 1]],
        [edgeKey(1, 3), [1, 3]]
    ])
    const replayFreeLinks = new Map([[edgeKey(5, 6), [5, 6]]])

    const replayState = createReplayTriangulationState(triangles, constrainedEdges, replayFreeLinks, [7, 3, 7], boundaryEdgeOrder)

    assert.deepEqual(
        [...replayState.links].map(([id, link]) => [id, link.firstNode, link.lastNode, link.frontier, link.triangleIds]),
        [
            [1, 4, 0, true, [8]],
            [2, 0, 1, true, [7]],
            [3, 1, 3, true, [3]],
            [4, 1, 2, false, [7, 3]],
            [5, 2, 0, false, [7, 8]],
            [6, 3, 2, false, [3]],
            [7, 2, 4, false, [8]],
            [8, 5, 6, false, []]
        ]
    )
    assert.deepEqual(
        [...replayState.triangles].map(([id, triangle]) => [id, triangle.edgeIds, triangle.edgeOrientations]),
        [
            [7, [2, 4, 5], [true, true, true]],
            [3, [4, 3, 6], [false, true, true]],
            [8, [5, 7, 1], [false, true, true]]
        ]
    )
    assert.deepEqual(exportReplayStateTriangulation(replayState), {
        triangles: [
            [2, 1, 3],
            [0, 1, 2],
            [0, 2, 4]
        ],
        triangleOrders: [3, 7, 8]
    })
    assert.equal(replayState.nextLinkId, 9)
    assert.equal(replayState.nextTriangleId, 9)
})
```

Also add a compatibility test proving caller arrays remain copied:

```js
test('compatibility edge-info insertion retains caller-array ownership', async () => {
    const { addReplayStateTriangleFromEdgeInfos } =
        await import('../../../src/mesh/sampler/bspline/polygons/cavity-replay.mjs')
    const replayState = createReplayState()
    const edgeIds = [
        ensureReplayStateLink(replayState, 0, 1, false),
        ensureReplayStateLink(replayState, 1, 2, false),
        ensureReplayStateLink(replayState, 2, 0, false)
    ]
    const orientations = [true, true, true]
    const triangleId = addReplayStateTriangleFromEdgeInfos(replayState, edgeIds, orientations)

    edgeIds[0] = 99
    orientations[0] = false
    assert.deepEqual(replayState.triangles.get(triangleId).edgeIds, [1, 2, 3])
    assert.deepEqual(replayState.triangles.get(triangleId).edgeOrientations, [true, true, true])
})
```

Add these imports and repository root beside the existing test imports:

```js
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
```

Then append the failing allocation contract:

```js
test('attaches replay triangles without transient mapped edge arrays', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/cavity-replay.mjs'),
        'utf8'
    )
    const startIndex = source.indexOf('export function addReplayStateTriangleFromNodes')
    const endIndex = source.indexOf('export function resolveReplayStateTriangleNodes', startIndex)

    assert.ok(startIndex >= 0 && endIndex > startIndex, 'Expected replay triangle attachment functions')
    const attachmentSource = source.slice(startIndex, endIndex)
    assert.match(attachmentSource, /addReplayStateTriangleFromEdgeValues\s*\(/)
    assert.doesNotMatch(attachmentSource, /edgeInfos\s*=\s*\[/)
    assert.doesNotMatch(attachmentSource, /edgeInfos\.map\s*\(/)
    assert.doesNotMatch(attachmentSource, /edgeIds\.slice\s*\(|edgeOrientations\.slice\s*\(/)
})
```

- [x] **Step 2: Run the replay tests before restructuring**

```bash
node --test test/src/mesh/replay-state-link-index.test.mjs
```

Expected: the state and ownership characterization tests PASS, while the allocation contract FAILS because the scalar helper does not exist.

Result: the two behavioral characterizations passed and the allocation contract failed on the missing scalar helper and existing mapped arrays.

- [x] **Step 3: Add the scalar triangle attachment primitive**

Add this private helper immediately before `addReplayStateTriangleFromEdgeInfos`:

```js
/**
 * Adds one replay-state triangle from scalar edge values without transient mapped arrays.
 *
 * @param {object} replayState Current replay mesh state.
 * @param {number} firstEdgeId First edge ID.
 * @param {boolean} firstOrientation First edge orientation.
 * @param {number} secondEdgeId Second edge ID.
 * @param {boolean} secondOrientation Second edge orientation.
 * @param {number} thirdEdgeId Third edge ID.
 * @param {boolean} thirdOrientation Third edge orientation.
 * @param {number|null} [requestedTriangleId=null] Requested positive triangle ID.
 * @param {number[]|null} [circleNodes=null] Node order for assigning the triangle’s circumcircle.
 * @returns {number} Allocated replay triangle ID.
 */
function addReplayStateTriangleFromEdgeValues(
    replayState,
    firstEdgeId,
    firstOrientation,
    secondEdgeId,
    secondOrientation,
    thirdEdgeId,
    thirdOrientation,
    requestedTriangleId = null,
    circleNodes = null
) {
    const triangleId =
        Number.isInteger(requestedTriangleId) && requestedTriangleId > 0 && !replayState.triangles.has(requestedTriangleId)
            ? requestedTriangleId
            : replayState.nextTriangleId
    replayState.nextTriangleId = Math.max(replayState.nextTriangleId, triangleId + 1)
    replayState.triangles.set(triangleId, {
        id: triangleId,
        edgeIds: [firstEdgeId, secondEdgeId, thirdEdgeId],
        edgeOrientations: [firstOrientation, secondOrientation, thirdOrientation]
    })
    attachReplayStateTriangleToLink(replayState, firstEdgeId, triangleId)
    attachReplayStateTriangleToLink(replayState, secondEdgeId, triangleId)
    attachReplayStateTriangleToLink(replayState, thirdEdgeId, triangleId)
    if (Array.isArray(circleNodes) && circleNodes.length === 3) {
        replayState.computedCircleSelection?.bindTriangleNodes?.(triangleId, circleNodes)
    } else {
        replayState.computedCircleSelection?.bindTriangle?.(replayState, triangleId)
    }
    return triangleId
}
```

Add the invoked helper immediately before the scalar triangle helper:

```js
/**
 * Attaches one triangle ID to one live replay link without duplicate incidence.
 *
 * @param {object} replayState Current replay mesh state.
 * @param {number} edgeId Live replay link ID.
 * @param {number} triangleId Replay triangle ID.
 * @returns {void}
 */
function attachReplayStateTriangleToLink(replayState, edgeId, triangleId) {
    const link = replayState.links.get(edgeId)
    if (link && !link.triangleIds.includes(triangleId)) {
        link.triangleIds.push(triangleId)
    }
}
```

- [x] **Step 4: Route node and compatibility insertion through scalar values**

Replace the transient `edgeInfos` plus two `.map()` calls in `addReplayStateTriangleFromNodes` with scalar locals:

```js
const firstEdgeInfo = ensureReplayStateLink(replayState, triangle[0], triangle[1], constrainedEdges.has(edgeKey(triangle[0], triangle[1])))
const secondEdgeInfo = ensureReplayStateLink(replayState, triangle[1], triangle[2], constrainedEdges.has(edgeKey(triangle[1], triangle[2])))
const thirdEdgeInfo = ensureReplayStateLink(replayState, triangle[2], triangle[0], constrainedEdges.has(edgeKey(triangle[2], triangle[0])))
return addReplayStateTriangleFromEdgeValues(
    replayState,
    Math.abs(firstEdgeInfo),
    firstEdgeInfo > 0,
    Math.abs(secondEdgeInfo),
    secondEdgeInfo > 0,
    Math.abs(thirdEdgeInfo),
    thirdEdgeInfo > 0,
    triangleId,
    triangle
)
```

Change `addReplayStateTriangleFromEdgeInfos` to pass the six array values into the scalar helper. This preserves copies because the scalar helper
allocates the two final three-element arrays.

- [x] **Step 5: Run focused replay and circle-binding tests**

```bash
node --test test/src/mesh/replay-state-link-index.test.mjs test/src/mesh/structured-bspline-polygon-patches.test.mjs test/src/mesh/structured-bspline-replay.test.mjs
```

Expected: all newly added tests PASS and no existing replay failure changes.

Result: all nine replay-index tests pass. The combined 42-test replay run passes 31 tests and retains exactly the same 11 inherited parity
failures as the preceding stage.

- [x] **Step 6: Run the combined `ph4m3-st.stp` performance gate**

Original import measurement for `ph4m3-st.stp` (`79b3499ecd01:docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md#L829`)

Expected: exact locked digest and geometry on every run. The sorted median must be at most `13.676 s`, 8% below `14.865 s`. If the gate misses,
capture a CPU profile before changing scope:

Original CPU profile command for `ph4m3-st.stp` (`79b3499ecd01:docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md#L836`)

Iterate only within lazy adjacency, numeric replay lookup, and transient replay allocation until the exact-output gate and median both pass.

Result: all three runs retained the exact digest and `1 / 4,248 / 2,572` geometry at `12.834 s`, `13.132 s`, and `13.274 s`. The `13.132 s`
median passes the `13.676 s` gate and improves 1.0% over Task 2's `13.266 s` median.

- [x] **Step 7: Commit the winning replay-construction stage**

```bash
git add src/mesh/sampler/bspline/polygons/cavity-replay.mjs test/src/mesh/replay-state-link-index.test.mjs
git commit -m "perf: streamline replay triangle construction"
```

---

### Task 4: Specialize Reusable Paired Triangle Replacement

**Files:**

- Modify: `src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs:208-630`
- Modify: `test/src/mesh/mutable-triangle-edge-index.test.mjs:427-492`

**Interfaces:**

- Consumes: existing `replaceTrianglesIndexed(replacements)` as the generic behavioral reference.
- Produces: unchanged `replaceTrianglePairIndexedReusable(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)` return shape,
  backed by fixed six-slot old/new scratch arrays.

- [x] **Step 1: Strengthen randomized equivalence and add fallback coverage**

Change the reusable paired-flip test loop from 100 to 1000 iterations. Append:

```js
test('falls back to generic reusable replacement when paired triangle indexes overlap', () => {
    const reusable = new MutableTriangleEdgeIndex([
        [0, 1, 2],
        [0, 2, 3]
    ])
    const reference = new MutableTriangleEdgeIndex([
        [0, 1, 2],
        [0, 2, 3]
    ])
    const firstReplacement = [0, 1, 3]
    const secondReplacement = [1, 2, 3]

    const actual = reusable.replaceTrianglePairIndexedReusable(0, firstReplacement.slice(), 0, secondReplacement.slice())
    const expected = reference.replaceTrianglesIndexed([
        { triangleIndex: 0, triangle: firstReplacement },
        { triangleIndex: 0, triangle: secondReplacement }
    ])

    assert.deepEqual(actual.affectedEdgeIds, expected.affectedEdgeIds)
    assert.deepEqual(
        actual.liveRecords.map((record) => [record.edgeId, record.rank, record.version]),
        expected.liveRecords.map((record) => [record.edgeId, record.rank, record.version])
    )
    assert.deepEqual(actual.retiredEdgeIds, expected.retiredEdgeIds)
    assert.deepEqual(reusable.orderedRecords().map(normalizeRecord), reference.orderedRecords().map(normalizeRecord))
    assert.deepEqual(reusable.triangles, reference.triangles)
})
```

Add these imports and repository root beside the existing test imports:

```js
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
```

Then append the failing source contract:

```js
test('uses fixed-size old and new slot storage for paired replacement', async () => {
    const source = await readFile(path.join(repoRoot, 'src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs'), 'utf8')
    const startIndex = source.indexOf('replaceTrianglePairIndexedReusable(')
    const endIndex = source.indexOf('/**\n     * Applies one triangle replacement', startIndex)

    assert.ok(startIndex >= 0 && endIndex > startIndex, 'Expected the reusable paired replacement implementation')
    const pairedSource = source.slice(startIndex, endIndex)
    assert.match(pairedSource, /#reusableOldPairEdgeIds/)
    assert.match(pairedSource, /#reusableNewPairEdgeIds/)
    assert.match(pairedSource, /#preparePairedEdgeIds\s*\(/)
    assert.match(pairedSource, /#finalizePairedReplacement\s*\(/)
})
```

- [x] **Step 2: Run the strengthened reference tests**

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs
```

Expected: equivalence and fallback tests PASS, while the fixed-size source contract FAILS because the scratch fields do not exist.

Result: 1,000 deterministic paired flips and the overlapping-index fallback passed; the fixed-size source contract failed on the missing scratch
fields as expected.

- [x] **Step 3: Add fixed-size scratch fields and generic fallback extraction**

Add the following private fields to the class. Each instance needs two independent six-slot buffers.

```js
#reusableOldPairEdgeIds = new Array(6)
#reusableNewPairEdgeIds = new Array(6)
```

Add this reusable-output reset helper:

```js
/**
 * Clears every scratch-backed reusable replacement output and generic event array.
 *
 * @returns {void}
 * @private
 */
#clearReusableChangeSet() {
    this.#reusableAffectedEdgeIds.length = 0
    this.#reusableEventEdgeIds.length = 0
    this.#reusableEventRanks.length = 0
    this.#reusableEventDeltas.length = 0
    this.#reusableLiveRecords.length = 0
    this.#reusableRetiredEdgeIds.length = 0
}
```

Extract the current reusable implementation into this complete generic fallback:

```js
/**
 * Replaces a pair through the generic event collector while retaining reusable outputs.
 *
 * @param {number} firstTriangleIndex First triangle index.
 * @param {number[]} firstTriangle First replacement.
 * @param {number} secondTriangleIndex Second triangle index.
 * @param {number[]} secondTriangle Second replacement.
 * @returns {{affectedEdgeIds: number[], liveRecords: MutableTriangleEdgeRecord[], retiredEdgeIds: number[]}} Reusable changes.
 * @private
 */
#replaceTrianglePairIndexedGenericReusable(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle) {
    this.#clearReusableChangeSet()
    this.#replaceTriangleIndexed(
        firstTriangleIndex,
        firstTriangle,
        false,
        this.#reusableAffectedEdgeIds,
        this.#reusableEventEdgeIds,
        this.#reusableEventRanks,
        this.#reusableEventDeltas
    )
    this.#replaceTriangleIndexed(
        secondTriangleIndex,
        secondTriangle,
        false,
        this.#reusableAffectedEdgeIds,
        this.#reusableEventEdgeIds,
        this.#reusableEventRanks,
        this.#reusableEventDeltas
    )
    this.#finalizeIndexedReplacement(
        this.#reusableAffectedEdgeIds,
        this.#reusableEventEdgeIds,
        this.#reusableEventRanks,
        this.#reusableEventDeltas,
        this.#reusableLiveRecords,
        this.#reusableRetiredEdgeIds
    )
    return this.#reusableChangeSet
}
```

- [x] **Step 4: Implement the paired six-slot delta**

Replace the public method body with the fixed-path selection:

```js
if (!this.#canUsePairedReplacement(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)) {
    return this.#replaceTrianglePairIndexedGenericReusable(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)
}

this.#clearReusableChangeSet()
this.#preparePairedEdgeIds(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)
this.#appendPairedAffectedEdgeIds()
if (!this.#validatePairedIncidentRanks(firstTriangleIndex, secondTriangleIndex)) {
    return this.#replaceTrianglePairIndexedGenericReusable(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)
}
this.#applyPairedSlotChanges(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)
this.#finalizePairedReplacement()
return this.#reusableChangeSet
```

Add the complete validation and preparation helpers:

```js
/**
 * Reports whether one replacement pair can use the distinct-triangle fixed path.
 *
 * @param {number} firstTriangleIndex First triangle index.
 * @param {number[]} firstTriangle First replacement.
 * @param {number} secondTriangleIndex Second triangle index.
 * @param {number[]} secondTriangle Second replacement.
 * @returns {boolean} Whether fixed-size paired replacement is valid.
 * @private
 */
#canUsePairedReplacement(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle) {
    return (
        Number.isInteger(firstTriangleIndex) &&
        Number.isInteger(secondTriangleIndex) &&
        firstTriangleIndex >= 0 &&
        secondTriangleIndex >= 0 &&
        firstTriangleIndex < this.#triangles.length &&
        secondTriangleIndex < this.#triangles.length &&
        firstTriangleIndex !== secondTriangleIndex &&
        Array.isArray(firstTriangle) &&
        firstTriangle.length === 3 &&
        Array.isArray(secondTriangle) &&
        secondTriangle.length === 3
    )
}

/**
 * Captures six old slot IDs and resolves six new slot IDs before live mutation.
 *
 * @param {number} firstTriangleIndex First triangle index.
 * @param {number[]} firstTriangle First replacement.
 * @param {number} secondTriangleIndex Second triangle index.
 * @param {number[]} secondTriangle Second replacement.
 * @returns {void}
 * @private
 */
#preparePairedEdgeIds(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle) {
    const firstRank = firstTriangleIndex * 3
    const secondRank = secondTriangleIndex * 3
    this.#reusableOldPairEdgeIds[0] = this.#slotEdgeIds[firstRank]
    this.#reusableOldPairEdgeIds[1] = this.#slotEdgeIds[firstRank + 1]
    this.#reusableOldPairEdgeIds[2] = this.#slotEdgeIds[firstRank + 2]
    this.#reusableOldPairEdgeIds[3] = this.#slotEdgeIds[secondRank]
    this.#reusableOldPairEdgeIds[4] = this.#slotEdgeIds[secondRank + 1]
    this.#reusableOldPairEdgeIds[5] = this.#slotEdgeIds[secondRank + 2]

    this.#reusableNewPairEdgeIds[0] = this.#resolveEdgeId(firstTriangle[0], firstTriangle[1])
    this.#reusableNewPairEdgeIds[1] = this.#resolveEdgeId(firstTriangle[1], firstTriangle[2])
    this.#reusableNewPairEdgeIds[2] = this.#resolveEdgeId(firstTriangle[2], firstTriangle[0])
    this.#reusableNewPairEdgeIds[3] = this.#resolveEdgeId(secondTriangle[0], secondTriangle[1])
    this.#reusableNewPairEdgeIds[4] = this.#resolveEdgeId(secondTriangle[1], secondTriangle[2])
    this.#reusableNewPairEdgeIds[5] = this.#resolveEdgeId(secondTriangle[2], secondTriangle[0])
}

/**
 * Preserves generic affected-edge ordering for a paired replacement.
 *
 * @returns {void}
 * @private
 */
#appendPairedAffectedEdgeIds() {
    for (let slotIndex = 0; slotIndex < 3; slotIndex += 1) {
        this.#pushUniqueEdgeId(this.#reusableAffectedEdgeIds, this.#reusableOldPairEdgeIds[slotIndex])
    }
    for (let slotIndex = 0; slotIndex < 3; slotIndex += 1) {
        this.#pushUniqueEdgeId(this.#reusableAffectedEdgeIds, this.#reusableNewPairEdgeIds[slotIndex])
    }
    for (let slotIndex = 3; slotIndex < 6; slotIndex += 1) {
        this.#pushUniqueEdgeId(this.#reusableAffectedEdgeIds, this.#reusableOldPairEdgeIds[slotIndex])
    }
    for (let slotIndex = 3; slotIndex < 6; slotIndex += 1) {
        this.#pushUniqueEdgeId(this.#reusableAffectedEdgeIds, this.#reusableNewPairEdgeIds[slotIndex])
    }
}

/**
 * Validates that every captured old slot is present in its live incident record.
 *
 * @param {number} firstTriangleIndex First triangle index.
 * @param {number} secondTriangleIndex Second triangle index.
 * @returns {boolean} Whether fixed mutation can proceed safely.
 * @private
 */
#validatePairedIncidentRanks(firstTriangleIndex, secondTriangleIndex) {
    for (let slotIndex = 0; slotIndex < 6; slotIndex += 1) {
        const triangleIndex = slotIndex < 3 ? firstTriangleIndex : secondTriangleIndex
        const rank = triangleIndex * 3 + (slotIndex % 3)
        const record = this.#recordsById[this.#reusableOldPairEdgeIds[slotIndex]]
        if (!record || !record.incidentRanks.includes(rank)) {
            return false
        }
    }
    return true
}
```

Add the complete fixed mutation and finalization helpers:

```js
/**
 * Commits six prevalidated slot changes and transfers replacement triangle ownership.
 *
 * @param {number} firstTriangleIndex First triangle index.
 * @param {number[]} firstTriangle First replacement.
 * @param {number} secondTriangleIndex Second triangle index.
 * @param {number[]} secondTriangle Second replacement.
 * @returns {void}
 * @private
 */
#applyPairedSlotChanges(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle) {
    for (let slotIndex = 0; slotIndex < 6; slotIndex += 1) {
        const previousEdgeId = this.#reusableOldPairEdgeIds[slotIndex]
        const nextEdgeId = this.#reusableNewPairEdgeIds[slotIndex]
        if (previousEdgeId === nextEdgeId) {
            continue
        }
        const triangleIndex = slotIndex < 3 ? firstTriangleIndex : secondTriangleIndex
        const rank = triangleIndex * 3 + (slotIndex % 3)
        const previousRecord = this.#recordsById[previousEdgeId]
        previousRecord.incidentRanks.splice(previousRecord.incidentRanks.indexOf(rank), 1)
    }

    this.#triangles[firstTriangleIndex] = firstTriangle
    this.#triangles[secondTriangleIndex] = secondTriangle

    for (let slotIndex = 0; slotIndex < 6; slotIndex += 1) {
        const previousEdgeId = this.#reusableOldPairEdgeIds[slotIndex]
        const nextEdgeId = this.#reusableNewPairEdgeIds[slotIndex]
        if (previousEdgeId === nextEdgeId) {
            continue
        }
        const triangleIndex = slotIndex < 3 ? firstTriangleIndex : secondTriangleIndex
        const rank = triangleIndex * 3 + (slotIndex % 3)
        const nextRecord = this.#resolveLiveRecord(nextEdgeId, rank, 0)
        this.#insertIncidentRank(nextRecord.incidentRanks, rank)
        this.#slotEdgeIds[rank] = nextEdgeId
    }
}

/**
 * Inserts one unique incident rank while retaining ascending order.
 *
 * @param {number[]} incidentRanks Sorted incident ranks.
 * @param {number} rank Rank to insert.
 * @returns {void}
 * @private
 */
#insertIncidentRank(incidentRanks, rank) {
    let insertionIndex = incidentRanks.length
    for (let rankIndex = 0; rankIndex < incidentRanks.length; rankIndex += 1) {
        if (incidentRanks[rankIndex] > rank) {
            insertionIndex = rankIndex
            break
        }
    }
    if (insertionIndex === incidentRanks.length) {
        incidentRanks.push(rank)
    } else {
        incidentRanks.splice(insertionIndex, 0, rank)
    }
}

/**
 * Reports whether paired old and new slots change membership for one edge.
 *
 * @param {number} edgeId Stable edge ID.
 * @returns {boolean} Whether at least one incident rank changed.
 * @private
 */
#didPairedMembershipChange(edgeId) {
    for (let slotIndex = 0; slotIndex < 6; slotIndex += 1) {
        const previousEdgeId = this.#reusableOldPairEdgeIds[slotIndex]
        const nextEdgeId = this.#reusableNewPairEdgeIds[slotIndex]
        if (previousEdgeId !== nextEdgeId && (previousEdgeId === edgeId || nextEdgeId === edgeId)) {
            return true
        }
    }
    return false
}

/**
 * Finalizes ranks, versions, live records, and retired IDs for the paired delta.
 *
 * @returns {void}
 * @private
 */
#finalizePairedReplacement() {
    for (const edgeId of this.#reusableAffectedEdgeIds) {
        const record = this.#recordsById[edgeId]
        if (!record || record.incidentRanks.length === 0) {
            this.#recordsById[edgeId] = undefined
            this.#reusableRetiredEdgeIds.push(edgeId)
            continue
        }
        record.rank = record.incidentRanks[0]
        if (this.#didPairedMembershipChange(edgeId)) {
            record.version = ++this.#versionCounter
        }
        this.#reusableLiveRecords.push(record)
    }
}
```

- [x] **Step 5: Run mutable-index and legalizer tests**

```bash
node --test test/src/mesh/mutable-triangle-edge-index.test.mjs test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/planar-holed-delaunay-performance.test.mjs
```

Expected: all focused tests PASS with exact reference equality after every randomized flip.

Result: all 24 mutable-index, legalizer, and planar-holed-Delaunay tests pass.

- [x] **Step 6: Run the combined `moon_buggy.stp` performance gate**

Original import measurement for `moon_buggy.stp` (`79b3499ecd01:docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md#L1252`)

Expected: digest `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba`, 1 mesh, 15,512 triangles, and 9,192 vertices
on every run. The sorted median must be at most `31.594 s`, 8% below `34.341 s`.

If the gate misses, capture the exact profile before further edits:

Original CPU profile command for `moon_buggy.stp` (`79b3499ecd01:docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md#L1261`)

Iterate only within the paired fixed-size delta and incident-rank update. Do not change the legalizer predicate, queue order, or topology.

Result: all three runs retained the exact digest and `1 / 15,512 / 9,192` geometry at `30.985 s`, `30.976 s`, and `30.997 s`. The sorted
`30.985 s` median passes the `31.594 s` ceiling and improves 9.8% over the `34.341 s` locked baseline.

- [x] **Step 7: Recheck `ph4m3-st.stp` after the combined index changes**

Original import measurement for `ph4m3-st.stp` (`79b3499ecd01:docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md#L1274`)

Expected: exact digest and geometry; median remains at or below `13.676 s`.

Result: all three runs retained the exact digest and `1 / 4,248 / 2,572` geometry at `12.713 s`, `12.724 s`, and `12.756 s`. The `12.724 s`
median passes the ceiling and improves 3.1% over Task 3's `13.132 s` median.

- [x] **Step 8: Commit the paired specialization**

```bash
git add src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs
git commit -m "perf: specialize paired triangle replacement"
```

---

### Task 5: Verify Exact Output, Gallery Throughput, And Release Metadata

**Files:**

- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md`

**Interfaces:**

- Consumes: all retained stage commits and the compare page served from this exact `main` checkout.
- Produces: full test evidence, six-model digest/timing table, two fresh CPU profiles, three gallery runs, release version `0.0.31`, and package
  dry-run evidence.

- [x] **Step 1: Run the complete focused change-area suite**

```bash
node --test test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs test/src/mesh/replay-state-link-index.test.mjs test/src/mesh/structured-bspline-polygon-patches.test.mjs test/src/mesh/structured-bspline-replay.test.mjs test/src/mesh/planar-holed-delaunay-performance.test.mjs test/src/tools/benchmark-src-hotpaths.test.mjs
```

Expected: every new test passes; no focused regression appears.

Result: 67 tests ran; 56 passed and the same 11 inherited structured-replay parity tests failed. Every new adjacency, replay-index,
replay-allocation, mutable-index, and benchmark test passed.

- [x] **Step 2: Run the complete `src` suite**

```bash
npm run test:src
```

Expected: at least the previous 702 total tests plus the new tests. The preceding inventory was 587 passes, 101 inherited failures, 9 skips,
and 5 TODOs; failure, skip, and TODO counts must not increase.

Result: 714 tests ran in `1,175,327.509 ms`; 599 passed, 101 inherited failures remained, 9 skipped, and 5 remained TODO. The pass count
increased by 12 without increasing any debt category.

- [x] **Step 3: Run all six locked models three times**

Original import measurement for `moon_buggy.stp`, `piston.stp`, `mycami2.stp`, `nasty_cheese.stp`, `ph4m3-st.stp`, `st203-bapl.stp` (`79b3499ecd01:docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md#L1331`)

Expected locked digests and geometry:

| Model              | Digest                                                             | Meshes / triangles / vertices | Final median ceiling |
| ------------------ | ------------------------------------------------------------------ | ----------------------------: | -------------------: |
| `moon_buggy.stp`   | `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba` |            1 / 15,512 / 9,192 |           `31.594 s` |
| `piston.stp`       | `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc` |             7 / 4,901 / 3,674 |            `7.358 s` |
| `mycami2.stp`      | `d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59` |             1 / 2,192 / 1,751 |             `142 ms` |
| `nasty_cheese.stp` | `7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291` |           1 / 33,669 / 28,676 |             `704 ms` |
| `ph4m3-st.stp`     | `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d` |             1 / 4,248 / 2,572 |           `13.676 s` |
| `st203-bapl.stp`   | `e1785dae12090e53e397553b2574b18f6c26b06aab8265162d3e8fba46858f0f` |          63 / 15,238 / 12,840 |           `38.388 s` |

The first and fifth ceilings enforce the 8% goal. The other ceilings are 5% above their locked baselines and must not be exceeded repeatedly.

Result: every run retained its locked digest and exact mesh/triangle/vertex counts.

| Model              | Raw elapsed runs                   | Sorted median |    Ceiling |
| ------------------ | ---------------------------------- | ------------: | ---------: |
| `moon_buggy.stp`   | `31.289 s`, `31.367 s`, `31.277 s` |    `31.289 s` | `31.594 s` |
| `piston.stp`       | `6.613 s`, `6.641 s`, `6.613 s`    |     `6.613 s` |  `7.358 s` |
| `mycami2.stp`      | `126 ms`, `122 ms`, `124 ms`       |      `124 ms` |   `142 ms` |
| `nasty_cheese.stp` | `629 ms`, `631 ms`, `616 ms`       |      `629 ms` |   `704 ms` |
| `ph4m3-st.stp`     | `12.723 s`, `12.672 s`, `12.737 s` |    `12.723 s` | `13.676 s` |
| `st203-bapl.stp`   | `34.360 s`, `34.280 s`, `34.341 s` |    `34.341 s` | `38.388 s` |

- [x] **Step 4: Capture fresh CPU profiles**

Original CPU profile command for `moon_buggy.stp`, `ph4m3-st.stp` (`79b3499ecd01:docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md#L1365`)

Aggregate self time for `#replaceTriangleIndexed`, `#finalizeIndexedReplacement`, `replaceTrianglePairIndexedReusable`,
`buildTriangleEdgeAdjacency`, `createReplayTriangulationState`, `ensureReplayStateLink`, `addReplayStateTriangleFromNodes`, and
`addReplayStateTriangleFromEdgeInfos`. Record the new totals beside the prior `3.362 s` moon replacement/finalization and approximately
`2.538 s` ph4 replay-construction/link/attachment clusters.

Result: the exact moon profile ran in `31.554 s`; its paired replacement self time is `0.911 s`, with the old generic replacement and
finalization functions absent from samples. That is 72.9% below the prior `3.362 s` replacement/finalization cluster. The exact PH4 profile
ran in `12.978 s`; `createReplayTriangulationState` (`0.258 s`), `ensureReplayStateLink` (`0.339 s`),
`addReplayStateTriangleFromNodes` (`0.524 s`), and `addReplayStateTriangleFromEdgeInfos` (`0.000 s`) total `1.122 s`, 55.8% below the prior
approximately `2.538 s` replay-construction cluster. `buildTriangleEdgeAdjacency` sampled at `0.372 s` for moon and `0.488 s` for PH4.

- [x] **Step 5: Verify the current checkout**

```bash
pwd
git rev-parse --show-toplevel
git status --short --branch
git worktree list
```

Check that the working directory is the Git root, the branch is `main` and exactly one worktree exists.

The paths agreed. At revision `534249754cbeeee324a26b04032f5ca049c22148` the only worktree used `main`.

- [x] **Step 6: Capture three complete browser-gallery runs**

Each run opened the archived AP203 gallery (`79b3499ecd01:test/testfiles/steptools-ap203`) in a fresh browser page. Timing began before the first model request and stopped after every card settled. Each run recorded elapsed time, ready-card count, summary counts, console errors, page errors and the timing-free canonical projection digest.

Expected for every run: 108/108 ready cards, 34 match / 15 mixed / 5 reference issue, zero browser errors, and digest
`21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`. The sorted elapsed median must be `113.391 s` or less.

If model or gallery gates miss while retained stages still show real focused wins, do not release. Profile the remaining cost and iterate only
inside the approved adjacency, replay-index, replay-allocation, and paired-replacement boundaries, then repeat Steps 1-6.

Result: every run completed 54 models and 108/108 ready cards with 34 match / 15 mixed / 5 reference issue, zero console or page errors,
and canonical digest `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`.

| Gallery run |     Elapsed | Cards   | Summary states                          | Errors | Canonical digest                                                   |
| ----------- | ----------: | ------- | --------------------------------------- | -----: | ------------------------------------------------------------------ |
| 1           | `121.033 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 2           | `117.860 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |
| 3           | `121.601 s` | 108/108 | 34 match / 15 mixed / 5 reference issue |      0 | `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e` |

The sorted median is `121.033 s`, which misses the `113.391 s` gate by `7.642 s`. Release metadata therefore remains at `0.0.30`.

The completed third gallery identified `tork.stp` as the critical final card at `54.99 s` active and `121.3 s` total. An isolated exact CPU
profile retained digest `6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5` and `88 / 11,929 / 10,609` geometry in `56.748 s`.
Its ten leading B-spline basis, surface-evaluation, and fixed-cache contributors total `32.899 s` of self time. By contrast, all eight
functions inside this pass's approved adjacency, replay-index, replay-allocation, and paired-replacement boundaries total only `0.078 s`
in the same profile. The remaining gallery gap therefore cannot be closed inside the approved scope; the next pass must explicitly expand
to B-spline surface evaluation before Steps 1-6 can be repeated.

- [ ] **Step 7: Bump release metadata only after all gates pass**

```bash
npm version 0.0.31 --no-git-tag-version
```

Expected: `package.json` and the root package version fields in `package-lock.json` become `0.0.31`; no Git tag is created.

- [ ] **Step 8: Run formatting, hygiene, and package verification**

```bash
npx prettier --write src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs src/mesh/sampler/bspline/polygons/interior-insertion.mjs src/mesh/sampler/bspline/polygons/boundary-triangles.mjs src/mesh/sampler/bspline/polygons/cavity-replay.mjs src/mesh/sampler/bspline/polygons/link-replay.mjs src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs test/src/mesh/replay-state-link-index.test.mjs test/src/tools/benchmark-src-hotpaths.test.mjs tools/benchmark-src-hotpaths.mjs docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md
npx prettier --check src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs src/mesh/sampler/bspline/polygons/interior-insertion.mjs src/mesh/sampler/bspline/polygons/boundary-triangles.mjs src/mesh/sampler/bspline/polygons/cavity-replay.mjs src/mesh/sampler/bspline/polygons/link-replay.mjs src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs test/src/mesh/constrained-delaunay-legalization.test.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs test/src/mesh/replay-state-link-index.test.mjs test/src/tools/benchmark-src-hotpaths.test.mjs tools/benchmark-src-hotpaths.mjs docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md
git diff --check
git status --short --branch
git worktree list --porcelain
npm pack --dry-run --json
```

Expected: changed-file formatting and `git diff --check` pass; branch remains `main`; exactly one worktree exists; package dry-run reports
version `0.0.31`.

- [ ] **Step 9: Record results and commit the release-facing pass**

Append exact raw timings, sorted medians, digests, geometry counts, profile self times, full-suite totals, gallery results, canonical digest,
package evidence, and every reverted non-winning experiment to this document.

```bash
git add package.json package-lock.json docs/plans/2026-07-15-replay-index-rendering-performance-implementation.md
git commit -m "chore: release replay index performance pass"
```

- [ ] **Step 10: Perform a final clean-state audit**

```bash
git status --short --branch
git log -6 --oneline --decorate
git worktree list
```

Expected: `main` contains the design, implementation-plan, retained stage, and release commits; no uncommitted files remain; exactly one
worktree exists.
