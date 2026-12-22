# Tork Near-WASM Performance Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

See the [design for the ordered performance comparisons](2026-07-15-ordered-near-wasm-rendering-performance-design.md).

**Goal:** Reduce exact `tork.stp` active import time by at least 20% as the first ordered step toward the near-WASM goal, without changing any serialized result value or existing test behavior.

**Architecture:** Extract the B-spline basis kernels into a focused module, add statement-order-exact degree-1/2 paths, then prepare tensor-grid axis state once per U/V sample so the coarse projector avoids repeated span/cache dispatch. Retain each stage only when three-run medians and exact-result locks prove a complete-model win.

**Tech Stack:** JavaScript ESM, Node.js test runner, operation-scoped B-spline evaluation contexts, V8 CPU profiles, SHA-256 exact-result locks, Playwright browser comparison.

## Global Constraints

- Work directly on the current `main` checkout; do not create a branch or worktree, even if the checkout is dirty.
- Production logic must be generic and may not contain model names, fixture paths, known coordinates, fixture-derived templates, or sample-specific thresholds.
- Preserve sampling counts, projection tolerances, refinement decisions, arithmetic statement order, triangle order, hierarchy, colors, units, and serialized result shape.
- Preserve `tork.stp` SHA-256 `6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5` and geometry `88 / 11,929 / 10,609`.
- Preserve canonical timing-free browser SHA-256 `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`.
- Use test-driven development: observe every new test fail for the intended reason before changing production code.
- Add JSDoc for every new function and method.
- Keep the generic basis evaluator as the fallback for degrees not explicitly specialized.
- Retain a stage only if its three-run median improves `tork.stp` by at least 5%; continue until the combined pass reaches at least 20% or a fresh profile proves the next bottleneck requires the next approved stage.

---

### Task 1: Lock Three-Run Tork Baseline And Browser WASM Ratio

**Files:**

- Read: archived `tork.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/tork.stp`)
- Read: `tools/profile-src-import.mjs`
- Update after measurement: `docs/plans/2026-07-15-tork-near-wasm-implementation.md`

**Interfaces:**

- Consumes: the current committed `main` importer and browser compare route.
- Produces: three isolated raw timings, a sorted median, one exact CPU profile, and current `src`/WASM active browser times.

- [x] **Step 1: Verify checkout identity and isolation**

```bash
git status --short --branch
git worktree list --porcelain
git rev-parse HEAD
```

Expected: branch `main`, exactly one worktree, and no uncommitted production changes.

- [x] **Step 2: Capture three isolated exact baselines**

Original import measurement for `tork.stp` (`79b3499ecd01:docs/plans/2026-07-15-tork-near-wasm-implementation.md#L50`)

Expected for every run:

```json
{
    "success": true,
    "digest": "6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5",
    "meshCount": 88,
    "triangleCount": 11929,
    "vertexCount": 10609
}
```

Record all raw elapsed values and the sorted median in this plan.

- [x] **Step 3: Capture the exact baseline CPU profile**

Original CPU profile command for `tork.stp` (`79b3499ecd01:docs/plans/2026-07-15-tork-near-wasm-implementation.md#L72`)

Expected: the exact digest and geometry above, with B-spline basis, surface-point, and fixed-cache work remaining the leading cluster.

- [x] **Step 4: Capture current browser active times**

The original run compared the `Import + render` rows for `src` and WASM after both cards settled. Three clean reloads provided the medians and ratio for the archived housing input (`79b3499ecd01:test/testfiles/steptools-ap203/tork.stp`).

Expected: 2/2 ready cards, no page/console errors, and the existing geometry/parity summary.

- [x] **Step 5: Commit the measured baseline**

```bash
git add docs/plans/2026-07-15-tork-near-wasm-implementation.md
git commit -m "docs: lock tork near-wasm baseline"
```

#### Baseline Results

The committed checkout was `main` at `782c806d22d76401f95cf495d437b808391b35e2`, with exactly one worktree and no uncommitted production
changes. Three isolated Node imports completed in `57.029 s`, `56.939 s`, and `57.189 s`, for a sorted median of `57.029 s`. Every run
retained the locked digest and exact `88 / 11,929 / 10,609` geometry summary.

The exact baseline profile completed in `57.828 s` and was written to
`/tmp/comparison-tork-near-wasm-before.YcDCAR/CPU.20260715.190603.511.0.001.cpuprofile`. Its leading self-time contributors remained generic basis
derivatives (`5.920 s`), surface-point dispatch (`5.294 s`), control-block point evaluation (`4.563 s`), cached polynomial derivative state
(`3.464 s`), fixed-cache `get` (`3.331 s`), general derivative state (`2.675 s`), cached basis resolution (`2.470 s`), fixed-cache `set`
(`1.952 s`), and generic basis values (`1.892 s`).

Three clean browser runs measured `src` at `55.18 s`, `54.90 s`, and `54.46 s`, for a `54.90 s` median. WASM measured `1.05 s`,
`1.05 s`, and `1.01 s`, for a `1.05 s` median. The starting active-time ratio is therefore `52.29x`. Both cards reached ready state in
every run, with zero browser errors or warnings.

---

### Task 2: Extract Basis Evaluation And Add Exact Degree-1/2 Kernels

**Files:**

- Create: `src/brep/surfaces/bspline/evaluation/basis-evaluation.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `test/src/mesh/bspline-basis-evaluation.test.mjs`

**Interfaces:**

- Consumes: `evaluateBsplineBasisFunctions(knotVector, span, parameter, degree)` and `evaluateBsplineBasisFunctionDerivatives(knotVector, span, parameter, degree, derivativeOrder)`.
- Produces: the same exports and return shapes, dispatched to exact degree-1/2/3 kernels with a generic fallback.

- [x] **Step 1: Write failing degree-1/2 and module-boundary tests**

Extend the deterministic oracle loop to cover degrees 1 and 2 as well as 3:

```js
for (const degree of [1, 2, 3]) {
    for (let caseIndex = 0; caseIndex < 2_000; caseIndex += 1) {
        const internalKnots = [random(), random(), random(), random()].sort((left, right) => left - right)
        if (caseIndex % 5 === 0) {
            internalKnots[2] = internalKnots[1]
        }
        const knotVector = [...new Array(degree + 1).fill(0), ...internalKnots, ...new Array(degree + 1).fill(1)]
        const candidateSpans = Array.from({ length: knotVector.length - degree - 1 }, (_, index) => index + degree).filter(
            (span) => span + 1 < knotVector.length && knotVector[span + 1] > knotVector[span]
        )
        const span = candidateSpans[caseIndex % candidateSpans.length]
        const lower = knotVector[span]
        const upper = knotVector[span + 1]
        const parameter = caseIndex % 7 === 0 ? lower : caseIndex % 11 === 0 ? upper : lower + (upper - lower) * random()
        assertExactNestedValues(
            evaluateBsplineBasisFunctions(knotVector, span, parameter, degree),
            evaluateReferenceBasisFunctions(knotVector, span, parameter, degree),
            `basis ${degree}/${caseIndex}`
        )
        for (let derivativeOrder = 0; derivativeOrder <= degree; derivativeOrder += 1) {
            assertExactNestedValues(
                evaluateBsplineBasisFunctionDerivatives(knotVector, span, parameter, degree, derivativeOrder),
                evaluateReferenceBasisFunctionDerivatives(knotVector, span, parameter, degree, derivativeOrder),
                `derivative ${degree}/${caseIndex}/${derivativeOrder}`
            )
        }
    }
}
```

Add a source-boundary assertion:

```js
const basisSource = await readFile(
    path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/basis-evaluation.mjs'),
    'utf8'
).catch(() => '')
assert.match(basisSource, /evaluateLinearBsplineBasisFunctions/)
assert.match(basisSource, /evaluateQuadraticBsplineBasisFunctions/)
assert.match(basisSource, /evaluateLinearBsplineBasisFunctionDerivatives/)
assert.match(basisSource, /evaluateQuadraticBsplineBasisFunctionDerivatives/)
```

- [x] **Step 2: Run RED**

```bash
node --test test/src/mesh/bspline-basis-evaluation.test.mjs
```

Expected: numeric oracle assertions still pass through the generic implementation; the new module/source assertions fail because the focused
module and degree-1/2 helpers do not exist.

- [x] **Step 3: Extract the unchanged public algorithms**

Move the two public basis functions, the existing cubic helpers, and the generic fallbacks into
`bspline-basis-evaluation.mjs`. In `surface-evaluation.mjs`, preserve local use and public compatibility with:

```js
import { evaluateBsplineBasisFunctionDerivatives, evaluateBsplineBasisFunctions } from './bspline-basis-evaluation.mjs'

export { evaluateBsplineBasisFunctionDerivatives, evaluateBsplineBasisFunctions } from './bspline-basis-evaluation.mjs'
```

- [x] **Step 4: Add exact linear and quadratic value kernels**

Dispatch before the generic fallback:

```js
if (degree === 1) {
    return evaluateLinearBsplineBasisFunctions(knotVector, span, parameter)
}
if (degree === 2) {
    return evaluateQuadraticBsplineBasisFunctions(knotVector, span, parameter)
}
if (degree === 3) {
    return evaluateCubicBsplineBasisFunctions(knotVector, span, parameter)
}
```

The linear helper must execute the generic level-1 statements literally:

```js
function evaluateLinearBsplineBasisFunctions(knotVector, span, parameter) {
    const basis = [1, 0]
    const left = [0, 0]
    const right = [0, 0]
    left[1] = parameter - knotVector[span]
    right[1] = knotVector[span + 1] - parameter
    let saved = 0
    const denominator = right[1] + left[1]
    const value = denominator === 0 ? 0 : basis[0] / denominator
    basis[0] = saved + right[1] * value
    saved = left[1] * value
    basis[1] = saved
    return basis
}
```

The quadratic helper must execute the same level-1 block followed by the generic level-2 statements, using fixed three-entry arrays and no
algebraic simplification.

- [x] **Step 5: Add exact linear and quadratic derivative kernels**

Dispatch degrees 1 and 2 before the existing cubic derivative dispatch. Each helper uses fixed-size `ndu`, left/right, derivative-result,
and two-row work arrays while retaining the generic loop body and final scaling. The only permitted changes from the generic body are fixed
array construction and constant `degree` values.

- [x] **Step 6: Run GREEN and focused parity coverage**

```bash
node --test \
    test/src/mesh/bspline-basis-evaluation.test.mjs \
    test/src/mesh/bspline-surface-evaluation-context.test.mjs \
    test/src/mesh/ap203-global-uncertainty-projection.test.mjs \
    test/src/mesh/structured-bspline-replay.test.mjs
```

Expected: all new exact-oracle cases pass with `Object.is`; existing known fixture debt remains unchanged.

- [x] **Step 7: Measure and retain only a complete-model win**

Run `tork.stp` three times. Require the exact digest/counts and a median at least 5% below Task 1. If the threshold is missed, remove only the
degree-1/2 dispatch/helpers while retaining the focused module extraction if source line count improves and focused performance is neutral.

- [x] **Step 8: Format, check, and commit**

```bash
npx prettier --write \
    src/brep/surfaces/bspline/evaluation/basis-evaluation.mjs \
    src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs \
    test/src/mesh/bspline-basis-evaluation.test.mjs
git diff --check
git add \
    src/brep/surfaces/bspline/evaluation/basis-evaluation.mjs \
    src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs \
    test/src/mesh/bspline-basis-evaluation.test.mjs \
    docs/plans/2026-07-15-tork-near-wasm-implementation.md
git commit -m "perf: specialize low-degree b-spline bases"
```

#### Low-Degree Kernel Results

The RED run passed all existing numeric behavior and failed only because the focused basis module and degree-1/2 helpers were absent. The
GREEN oracle compared 6,000 deterministic degree-1/2/3 cases and every derivative order through the degree with `Object.is`; all cases
passed. The combined focused run passed 35 tests and reproduced the same 9 inherited structured-replay/reference-parity failures documented by
the preceding cubic pass.

Three exact `tork.stp` runs completed in `47.181 s`, `46.467 s`, and `46.562 s`, for a `46.562 s` median. This is `18.35%` below the
`57.029 s` baseline. Every run retained digest `6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5` and exact
`88 / 11,929 / 10,609` geometry. The stage clears the 5% retention threshold and is retained.

---

### Task 3: Add Exact Prepared Tensor-Grid Evaluation

**Files:**

- Create: `src/brep/surfaces/bspline/evaluation/prepared-bspline-surface-grid.mjs`
- Create: `test/src/mesh/prepared-bspline-surface-grid.test.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`

**Interfaces:**

- Consumes: a B-spline surface, ordered U parameters, ordered V parameters, and existing evaluation options.
- Produces: `evaluatePreparedBsplineSurfaceGridPoints(surface, uParameters, vParameters, options)` returning a flat U-outer/V-inner `number[][]` point array.
- Produces internally exported `prepareBsplineSurfacePointAxisState(...)` and `evaluateBsplineSurfacePointFromPreparedAxes(...)` without changing the public package entry point.

- [x] **Step 1: Write a failing module-contract test**

Read the expected module source with a missing-file fallback and assert:

```js
const moduleSource = await readFile(modulePath, 'utf8').catch(() => '')
assert.match(moduleSource, /export function evaluatePreparedBsplineSurfaceGridPoints/)
```

- [x] **Step 2: Run the contract test RED**

```bash
node --test test/src/mesh/prepared-bspline-surface-grid.test.mjs
```

Expected: assertion failure because the module does not exist.

- [x] **Step 3: Add the minimal scalar-compatible module**

Create the named export with complete JSDoc and a U-outer/V-inner scalar loop:

```js
export function evaluatePreparedBsplineSurfaceGridPoints(surface, uParameters, vParameters, options = {}) {
    const points = new Array(uParameters.length * vParameters.length)
    let pointIndex = 0
    for (const u of uParameters) {
        for (const v of vParameters) {
            points[pointIndex] = evaluateBsplineSurfacePoint(surface, [u, v], options)
            pointIndex += 1
        }
    }
    return points
}
```

Run the contract test and require GREEN before adding preparation behavior.

- [x] **Step 4: Write failing exactness and redundant-knot-read tests**

Build synthetic rational/non-rational, periodic/non-periodic surfaces at degrees 1, 2, 3, 5, and 11. For each, compare the prepared output
with scalar calls using `Object.is` for every coordinate and verify flat U-outer/V-inner ordering.

Wrap both knot vectors in numeric-index-reading proxies. Evaluate the same grid once through repeated scalar calls and once through the
prepared API using separate equal surfaces. Assert:

```js
assert.ok(preparedKnotReads < scalarKnotReads / 2, `${preparedKnotReads} !< ${scalarKnotReads} / 2`)
```

- [x] **Step 5: Run preparation RED**

```bash
node --test test/src/mesh/prepared-bspline-surface-grid.test.mjs
```

Expected: point exactness passes through the scalar implementation; the knot-read bound fails because the module repeats scalar span lookup
for every Cartesian pair.

- [x] **Step 6: Restructure scalar point evaluation into prepared axis state**

Add two internal exports to `surface-evaluation.mjs`, with JSDoc for each function.

- `prepareBsplineSurfacePointAxisState(surface, axis, parameter, options = {})`
- `evaluateBsplineSurfacePointFromPreparedAxes(surface, uState, vState)`

Each prepared axis stores the following fields.

```js
const axisState = { basis, parameter, span, surfaceContext }
```

`prepareBsplineSurfacePointAxisState` clamps or periodically normalizes one scalar with the same current expressions, locates the same span,
and resolves the same exact basis cache. `evaluateBsplineSurfacePointFromPreparedAxes` calls the existing compiled control-block kernel when
a context entry exists; otherwise it runs the current direct U-outer/V-inner point loop.

Extract the shared point-accumulation kernel from `evaluateBsplineSurfacePoint`, while retaining the scalar function's existing direct span
and basis lookup so the scalar path does not acquire state-object overhead. Have the prepared point function call the shared kernel. Preserve
the old function's statement order inside the direct and control-block kernels.

- [x] **Step 7: Replace scalar grid calls with prepared axis arrays**

Resolve the operation-scoped surface entry once, prepare each U state once and each V state once, then evaluate the Cartesian pairs:

```js
const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
const preparedOptions = { ...options, surfaceContext }
const uStates = uParameters.map((parameter) => prepareBsplineSurfacePointAxisState(surface, 'u', parameter, preparedOptions))
const vStates = vParameters.map((parameter) => prepareBsplineSurfacePointAxisState(surface, 'v', parameter, preparedOptions))
const points = new Array(uStates.length * vStates.length)
let pointIndex = 0
for (const uState of uStates) {
    for (const vState of vStates) {
        points[pointIndex] = evaluateBsplineSurfacePointFromPreparedAxes(surface, uState, vState)
        pointIndex += 1
    }
}
return points
```

- [x] **Step 8: Run GREEN and focused evaluator coverage**

```bash
node --test \
    test/src/mesh/prepared-bspline-surface-grid.test.mjs \
    test/src/mesh/bspline-basis-evaluation.test.mjs \
    test/src/mesh/bspline-surface-evaluation-context.test.mjs
```

Expected: exact scalar equivalence for every point and prepared knot reads less than half the scalar count.

- [x] **Step 9: Format, check, and commit the unused prepared API**

```bash
npx prettier --write \
    src/brep/surfaces/bspline/evaluation/prepared-bspline-surface-grid.mjs \
    src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs \
    test/src/mesh/prepared-bspline-surface-grid.test.mjs
git diff --check
git add \
    src/brep/surfaces/bspline/evaluation/prepared-bspline-surface-grid.mjs \
    src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs \
    test/src/mesh/prepared-bspline-surface-grid.test.mjs
git commit -m "perf: prepare b-spline tensor grids"
```

#### Prepared Grid Results

The module-contract RED failed only because the focused entry point was absent. After the minimal scalar implementation passed, the
preparation RED preserved every scalar point but reported equal knot reads (`240` prepared versus `240` scalar), proving it exercised the
redundant Cartesian lookup. The final implementation passed all 17 basis, context, exact-grid, ordering, periodic, rational, degree-5, and
degree-11 cases. Prepared reads fell below half the scalar count as required, while every coordinate remained `Object.is` exact.

An unused-API smoke import retained the locked `tork.stp` digest and geometry in `44.578 s`. This confirms that extracting the shared point
kernel did not introduce a complete-model regression before projection integration.

---

### Task 4: Use Prepared Grids In The Coarse Surface Projector

**Files:**

- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`
- Modify: `test/src/mesh/prepared-bspline-surface-grid.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

**Interfaces:**

- Consumes: `evaluatePreparedBsplineSurfaceGridPoints(...)`.
- Produces: unchanged `projectPointToBsplineSurface(...)` results with prepared point data only for the existing rectangular coarse scan.

- [x] **Step 1: Write failing projection integration tests**

Add a source guard requiring the prepared import/call and forbidding `evaluateBsplineSurfacePoint` inside the rectangular coarse-loop source
slice. The existing surface-context and uncertainty-projection suites remain the behavioral oracle for synthetic rational, periodic,
quadratic, and cubic projection results.

- [x] **Step 2: Run integration RED**

```bash
node --test \
    test/src/mesh/prepared-bspline-surface-grid.test.mjs \
    test/src/mesh/mesh-builder-performance.test.mjs
```

Expected: projection numeric cases pass through scalar code; the source guard fails because the prepared grid is not used.

- [x] **Step 3: Prepare the existing U/V parameter arrays**

Immediately before the coarse scan, build arrays with the existing interpolation expression:

```js
const uParameters = Array.from({ length: uSampleCount + 1 }, (_, uIndex) => lerp(uStart, uEnd, uIndex / uSampleCount))
const vParameters = Array.from({ length: vSampleCount + 1 }, (_, vIndex) => lerp(vStart, vEnd, vIndex / vSampleCount))
const coarsePoints = evaluatePreparedBsplineSurfaceGridPoints(surface, uParameters, vParameters, { clampUv: false })
```

- [x] **Step 4: Consume points in the unchanged candidate order**

Replace only scalar point calculation inside the nested loops:

```js
let coarsePointIndex = 0
for (let uIndex = 0; uIndex <= uSampleCount; uIndex += 1) {
    const u = uParameters[uIndex]
    for (let vIndex = 0; vIndex <= vSampleCount; vIndex += 1) {
        const v = vParameters[vIndex]
        const candidate = coarsePoints[coarsePointIndex]
        coarsePointIndex += 1
        const distance = pointDistanceSquared(point, candidate)
        registerCoarseSeed([u, v], distance)
        if (distance < bestDistance) {
            bestDistance = distance
            bestU = u
            bestV = v
        }
    }
}
```

Do not alter seed registration or any later refinement code.

- [x] **Step 5: Run GREEN and exact model smoke**

Original import measurement for `tork.stp` and associated tests (`79b3499ecd01:docs/plans/2026-07-15-tork-near-wasm-implementation.md#L504`)

Expected: focused tests have no new failure, and `tork.stp` retains its exact digest/counts.

- [x] **Step 6: Measure three runs and retain only a win**

Run three exact imports. Require the combined median to be at least 20% below Task 1 and the prepared-grid stage itself to improve the prior
retained median by at least 5%. If not, capture a fresh profile before deciding whether the approved exact cache-leaf stage is necessary.

- [x] **Step 7: Format, check, and commit**

```bash
npx prettier --write \
    src/brep/surfaces/bspline/projection/surface-projection.mjs \
    test/src/mesh/prepared-bspline-surface-grid.test.mjs \
    test/src/mesh/mesh-builder-performance.test.mjs
git diff --check
git add \
    src/brep/surfaces/bspline/projection/surface-projection.mjs \
    test/src/mesh/prepared-bspline-surface-grid.test.mjs \
    test/src/mesh/mesh-builder-performance.test.mjs \
    docs/plans/2026-07-15-tork-near-wasm-implementation.md
git commit -m "perf: batch b-spline projection grids"
```

#### Projection Grid Results

The integration RED failed because the projector neither imported nor called the prepared-grid entry point. After the rectangular coarse
scan alone was switched to the prepared points, all 29 focused basis, context, uncertainty, batching, and performance-contract tests passed.
The structured replay oracle retained its same nine previously documented parity failures, with no new failure family.

The first exact model smoke completed in `43.611 s`. The retained three-run sample completed in `42.668 s`, `42.990 s`, and `42.639 s`,
for a median of `42.668 s`. Every run retained digest
`6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5`, 88 meshes, 11,929 triangles, and 10,609 vertices. The
combined improvement is 25.2% relative to the locked `57.029 s` baseline, and the prepared projection stage improves the retained
`46.562 s` low-degree median by 8.4%. Both retention gates pass.

The exact post-grid CPU profile completed in `43.955 s` at
`/tmp/comparison-tork-near-wasm-after-grid.LqQqd3/CPU.20260715.193437.41190.0.001.cpuprofile`. The largest remaining exact-cache cluster is
`FixedBsplineParameterCache.get` at `2.932 s` plus `set` at `1.613 s`. It is accompanied by cached surface derivatives at `3.470 s`,
generic derivative state at `2.658 s`, and separate point evaluation at `2.896 s`, so the approved exact cache-leaf stage is selected.

---

### Task 4B: Share Exact Operation-Scoped Basis Leaves

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `test/src/mesh/bspline-basis-evaluation.test.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

**Interfaces:**

- Adds: `BsplineSurfaceEvaluationEntry.resolveBasisLeafCache(axis)` for internal operation-scoped use.
- Keeps: the context-free surface caches and public evaluator results unchanged.
- Stores: one exact `{basis, derivatives}` leaf per surface, axis, span, and parameter.

- [x] **Step 1: Write the failing exact-leaf behavior and source tests**

Require an operation-scoped surface entry to return one bounded exact leaf cache for each axis. After derivative evaluation, require the
leaf's basis slot to be the identical order-zero derivative row, then require a point evaluation at the same parameter to reuse that leaf
without growing the cache. Cover derivative orders one and two, axis isolation, bounded clear behavior, and exact contextual versus
context-free results. Require production context source to use one leaf cache per axis and no independent derivative-cache map.

- [x] **Step 2: Prove derivative order-zero rows are exact basis values**

Extend the deterministic degree 1/2/3 oracle and representative generic degrees 5 and 11 to require `Object.is` equality between every
direct basis value and the derivative evaluator's order-zero row. This is the arithmetic precondition for populating an empty basis slot
from derivative evaluation.

- [x] **Step 3: Run RED**

```bash
node --test \
    test/src/mesh/bspline-basis-evaluation.test.mjs \
    test/src/mesh/bspline-surface-evaluation-context.test.mjs \
    test/src/mesh/mesh-builder-performance.test.mjs
```

Expected: basis arithmetic remains green; leaf API and source contracts fail because basis and derivative caches are still independent.

- [x] **Step 4: Introduce one exact leaf cache per operation-scoped axis**

Replace the context entry's independent basis and derivative caches with two `FixedBsplineParameterCache` instances containing leaves of
this exact shape:

```js
{
    ;(basis, derivatives)
}
```

`derivatives` is indexed by exact requested derivative order. Preserve the existing cache limit and complete-clear behavior. Do not share
leaves across axes, surfaces, spans, parameters, or operation contexts.

- [x] **Step 5: Resolve basis and derivative slots through the shared leaf**

Inside an operation scope, perform one exact leaf lookup. Basis evaluation populates only a missing basis slot. Derivative evaluation
populates its exact order slot and, only when basis is absent, assigns `derivatives[0]` by identity. Mutating a present leaf must not call
`cache.set` again. Retain the existing independent context-free caches as the fallback.

- [x] **Step 6: Run focused GREEN and exact tork smoke**

Original import measurement for `tork.stp` and associated tests (`79b3499ecd01:docs/plans/2026-07-15-tork-near-wasm-implementation.md#L618`)

- [x] **Step 7: Measure three runs and retain only a repeatable win**

Require exact digest and geometry on all runs. Retain only if the median improves by at least 5% over `42.668 s`; otherwise capture a fresh
profile and revert this stage unless the profile proves a larger downstream benefit without an earlier-target regression.

- [x] **Step 8: Revert the rejected implementation and record the result**

#### Exact Leaf Rejection Results

The behavior RED failed on the absent leaf API and independent-cache source contract. The exact arithmetic precondition passed across all
6,000 deterministic degree 1/2/3 cases plus representative degree 5 and 11 cases. The implementation then passed all 35 focused basis,
context, bounded-cache, prepared-grid, uncertainty, projection, and source-contract tests, and every complete-model run retained the locked
digest and geometry.

The initial exact smoke took `44.159 s`. The three-run sample took `42.752 s`, `45.020 s`, and `43.596 s`, for a median of `43.596 s`.
That is 2.2% slower than the retained `42.668 s` median and misses the required `40.535 s` retention threshold. A diagnostic exact profile
at `/tmp/comparison-tork-basis-leaf-rejected.QL7SKK/CPU.20260715.194327.56920.0.001.cpuprofile` showed that cache `get` rose to `3.168 s`,
cache `set` remained `1.592 s`, and the added `resolveBasisLeafCache` dispatch itself cost `1.032 s`. Exact leaf sharing therefore did not
reduce the dominant lookup volume. The entire production and test implementation was reverted; only this negative evidence is retained.

---

### Task 4C: Batch Fixed-Axis Iso-Line Projection Scans

The retained post-grid profile attributes `20.432 s` inclusive time to `projectPointToBsplineSurfaceIsoLine`, including `13.626 s`
inclusive time in scalar `evaluateBsplineSurfacePoint`. This makes the already approved fixed-axis prepared-grid extension the next stage.

**Files:**

- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write and run a failing source contract**

Require the iso-line coarse scan to call `evaluatePreparedBsplineSurfaceGridPoints` and forbid scalar point evaluation between the prepared
variable-parameter array and the existing lower/upper refinement bounds. Existing context and uncertainty tests remain numeric oracles.

- [x] **Step 2: Prepare the exact fixed-axis scan**

Build `variableParameters` with the existing `lerp(variableBounds[0], variableBounds[1], sampleIndex / sampleCount)` expression. For fixed U,
evaluate `[clampedFixedValue] x variableParameters`; for fixed V, evaluate `variableParameters x [clampedFixedValue]`. Both prepared layouts
produce the exact existing sample order.

- [x] **Step 3: Consume prepared points without changing selection or refinement**

Use `coarsePoints[sampleIndex]` only for the existing coarse distance loop. Keep `<` comparison behavior, best index/value updates,
neighbor bounds, Newton refinement on the curve, and final scalar point fallback unchanged.

- [x] **Step 4: Run focused GREEN and exact model smoke**

Run the prepared-grid, performance, context, uncertainty, and structured-replay suites, accepting only the same inherited replay failures.
Then require the locked tork digest and geometry from one complete smoke import.

- [x] **Step 5: Retain only a repeatable complete-model win**

Run three isolated exact imports. Require at least a 5% median improvement over `42.668 s`; otherwise profile and revert.

- [x] **Step 6: Revert the rejected implementation and record the result**

#### Iso-Line Batch Rejection Results

The source contract failed on the absent prepared scan, then the implementation passed all 30 focused context, uncertainty, prepared-grid,
projection, and performance-contract tests. The structured replay suite retained its same nine inherited failures. Every complete-model
run retained the exact tork digest and geometry.

The initial smoke took `44.673 s`. The three-run sample took `43.642 s`, `43.590 s`, and `44.411 s`, for a median of `43.642 s`, which is
2.3% slower than the retained `42.668 s`. The exact diagnostic profile at
`/tmp/comparison-tork-iso-batch-rejected.qGw8ag/CPU.20260715.195220.73043.0.001.cpuprofile` showed that scalar point-dispatch self-time fell, but
`evaluatePreparedBsplineSurfaceGridPoints` added `1.264 s`, its mapping callback added `0.548 s`, axis preparation added `0.442 s`, and
iso-line function self-time rose to `1.807 s`. The unchanged control-block point sum remained the leader at `4.488 s`. The production and
test changes were reverted; the next stage must reduce the point kernel itself rather than merely changing its caller.

---

### Task 4D: Specialize Complete Compiled Control Blocks

The retained profile's largest self-time remains the compiled control-block point sum at `4.671 s`, while active-block lookup contributes
another `1.332 s`. STEP B-spline surfaces normally provide every active pole, but the hot kernel still checks a validity byte for every
pole and the context still performs nested map lookup for repeated span pairs.

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write and run failing complete-block contracts**

Require compiled blocks to expose `complete`, true only when every active pole exists. Require repeated same-span lookup identity, map-backed
identity after switching spans, and clear invalidation. Compare contextual and context-free point arithmetic for complete/incomplete and
rational/non-rational synthetic surfaces. Require a source-level last-block fast path and a validity-free complete-block kernel.

- [x] **Step 2: Add exact last-block memoization and completeness metadata**

Store the last U span, V span, and block on the surface entry. Update it for both map hits and new blocks; reset it on clear. Track one
boolean while compiling values and weights. Do not change array values, weights, valid bytes, map bounds, or control order.

- [x] **Step 3: Add complete non-rational and rational accumulation paths**

For complete blocks, omit only the proven-always-true valid check. Hoist U basis and degree bounds while preserving each basis
multiplication and X/Y/Z/denominator accumulation statement in its existing U-outer/V-inner order. Keep the current valid-aware loops as
the incomplete fallback.

- [x] **Step 4: Run focused GREEN and exact tork smoke**

Run basis, context, prepared-grid, uncertainty, projection, performance, and structured replay coverage, then the locked exact tork import.

- [x] **Step 5: Retain only a repeatable complete-model win**

Run three isolated exact imports and require at least a 5% median improvement over `42.668 s`; otherwise profile and revert.

- [x] **Step 6: Format, check, and commit**

```bash
git commit -m "perf: specialize complete b-spline control blocks"
```

#### Complete Control Block Results

The behavior RED failed because compiled blocks lacked completeness metadata and the repeated-span fast path. The source contract also
failed on the missing validity-free kernel. After implementation, all 31 focused context, incomplete/rational fallback, prepared-grid,
uncertainty, projection, and performance-contract tests passed. The structured replay oracle retained its known pre-existing parity debt,
and every complete-model run preserved the locked digest and geometry.

The initial exact smoke took `39.531 s`. The three-run sample took `40.350 s`, `40.235 s`, and `41.163 s`, for a median of `40.350 s`.
This stage improves the retained `42.668 s` median by 5.4%, and the combined improvement from the `57.029 s` baseline is 29.2%.

The exact retained profile completed in `40.622 s` at
`/tmp/comparison-tork-after-complete-block.a1Un6n/CPU.20260715.200114.82288.0.001.cpuprofile`. Active-block lookup fell from `1.332 s` to
`0.398 s`; the complete point kernel plus its basis-state caller now contributes `3.208 s`, down from `5.161 s`. Full B-spline point
projection nevertheless remains `35.109 s` inclusive, split across tolerance calculation and face sampling.

---

### Task 4E: Cache Exact Default Point Projections Per Operation

Many topology edges expose identical 3D endpoints and shared sample coordinates to tolerance construction, boundary sampling, and face
classification. Those phases already share one synchronous B-spline surface evaluation context, but only basis and control data are cached;
the same default unseeded point projection can still replay the complete coarse, Newton, and iso solve.

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/prepared-bspline-surface-grid.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact cache behavior and integration contracts**

Require exact 3D numeric keys, distinct signed-zero keys, surface/context isolation, bounded complete clear, and fresh returned UV arrays. Require
the default unseeded projection path to consult/store the operation cache, while seeded or option-bearing projections bypass it.

- [x] **Step 2: Add one bounded exact point-projection cache per surface entry**

Use nested numeric maps for X/Y/Z and explicit signed-zero sentinels. Skip non-finite coordinates. Bound entries by the existing context basis
limit and clear completely before inserting past the bound. Cache owned UV copies only.

- [x] **Step 3: Integrate only pre-existing operation scopes**

When `projectPointToBsplineSurface` finds an active/explicit context, use the cache only for `seedUv === null` and an options object with no
own keys. Return a copy on hits, and store a copy after the unchanged solve. Do not add cache overhead to a one-off context created by the
projection function itself.

- [x] **Step 4: Run focused GREEN, replay coverage, and exact tork smoke**

Require all context/projection/prepared/uncertainty contracts, the known replay baseline, and the locked complete-model digest and geometry.

- [x] **Step 5: Retain only a repeatable 5% median win**

Compare three exact imports with `40.350 s`; profile and revert if the median is not at least 5% faster.

- [x] **Step 6: Format, check, and commit**

```bash
git commit -m "perf: cache exact b-spline point projections"
```

#### Exact Point Projection Cache Results

The behavior RED failed because the surface evaluation entry had no exact point-projection API, and the integration contract failed because
the public projector never consulted operation-scoped projection state. The retained implementation distinguishes signed zero, skips
non-finite coordinates, owns cached UV copies, clears at the existing bounded limit, and bypasses seeded and option-bearing calls.

All 36 final focused basis, context, prepared-grid, uncertainty, projection, and performance-contract tests passed. The structured replay
oracle remained at its established baseline of 14 passes and 11 known pre-existing parity failures, with no changed failure family. The exact
tork smoke took `34.786 s`; the three-run sample took `35.420 s`, `35.711 s`, and `36.039 s`, for a median of `35.711 s`. Every run preserved digest
`6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5`, 88 meshes, 11,929 triangles, and 10,609 vertices.

This stage improves the retained `40.350 s` median by 11.5%, and the combined improvement from the `57.029 s` baseline is 37.4%.

The retained exact CPU profile completed in `35.724 s` at
`/tmp/comparison-tork-after-projection-cache.6m15UO/CPU.20260715.201322.97111.0.001.cpuprofile`. Default B-spline point projection fell from
`35.109 s` inclusive to two remaining owner-tolerance chains of about `9.5 s` each plus the face-sampling chain. The owner-tolerance scan
still starts a separate surface evaluation scope for every one of its 23 exact curve samples, making cross-sample context reuse the next
structural stage.

---

### Task 4F: Share One Exact Evaluation Scope Across Each Owner-Tolerance Scan

Measuring the deviation between a curve and its pcurve at matching parameters projects 23 points onto the same surface. Each projection currently creates and destroys a B-spline evaluation context even though every point uses the same immutable surface descriptor. Reusing one synchronous context
across the complete measurement can share exact span, basis, control-block, polynomial, and repeated endpoint-projection entries without
changing any sample, solve, comparison, or arithmetic order.

**Files:**

- Modify: `src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write a failing operation-scope integration contract**

Require the owner B-spline tolerance entry point to run its projected and endpoint-pcurve measurements inside
`withBsplineSurfaceEvaluationContext` only when the owner is a B-spline surface.

- [x] **Step 2: Extract the unchanged tolerance body behind one synchronous scope**

Keep every existing validation, curve description, range check, multiplication, projection, and `Math.max` statement in its current order.
For a B-spline owner, invoke the unchanged body inside one evaluation scope; retain the direct path for every other surface type.

- [x] **Step 3: Run focused GREEN, replay coverage, and exact tork smoke**

Run the performance contract, context, uncertainty, and structured replay oracles. Require the locked tork digest and geometry.

- [x] **Step 4: Retain only a repeatable 5% median win**

Compare three isolated exact imports with `35.711 s`; profile and revert if the median is not at least 5% faster.

- [x] **Step 5: Format, check, and commit**

```bash
git commit -m "perf: share b-spline tolerance evaluation scopes"
```

#### Owner-Tolerance Evaluation Scope Results

The integration RED failed because the tolerance module did not import or use the operation-scoped B-spline evaluation context. The retained
implementation validates and describes the curve exactly once as before, then runs the unchanged projected and endpoint-pcurve measurements
inside one context only for a B-spline owner. All 31 focused context, uncertainty, and performance-contract tests passed. The structured
replay oracle remained at 14 passes and the same 11 known pre-existing parity failures.

The exact tork smoke took `33.217 s`. The three isolated runs took `33.473 s`, `33.519 s`, and `33.910 s`, for a median of `33.519 s`.
Every run preserved the locked digest and 88 meshes, 11,929 triangles, and 10,609 vertices. This stage improves the retained `35.711 s`
median by 6.1%, and the combined improvement from the `57.029 s` baseline is 41.2%.

The retained exact profile completed in `34.025 s` at
`/tmp/comparison-tork-after-tolerance-scope.XZx2Oj/CPU.20260715.202251.6221.0.001.cpuprofile`. It shows the same direct projected-gap scan at about
`9.2 s` inclusive in both the document and free-shape tolerance passes, plus the earlier bounding-scope pass. The nearest-projection gap is
independent of the later linear-deflection gate, but the existing combined tolerance cache includes linear deflection in its key and therefore
cannot reuse that expensive invariant measurement.

---

### Task 4G: Reuse Exact Projected Gaps Across Meshing-Settings Passes

One import deliberately constructs bounding, document, and placed free-shape settings with different linear deflections. The direct 23-point
nearest-projection gap for an edge/owner/range does not consume linear deflection, yet it is recomputed in each settings pass because only the
final deflection-dependent tolerance pair is cached. Add a separate caller-owned cache for the raw exact projected gap; keep endpoint-pcurve
gating and final edge/shape tolerance caches unchanged.

**Files:**

- Modify: `src/mesh/mesh-builder.mjs`
- Modify: `src/mesh/sampler/core.mjs`
- Modify: `src/mesh/sampler/geometry/bounds/bounds.mjs`
- Modify: `src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs`
- Modify: `test/src/mesh/surface-sampler-utils.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact cache-reuse and wiring contracts**

Using two structurally equivalent owner descriptors and different linear deflections, require one raw projected-gap entry while retaining two
final tolerance entries. Require the mesh build context to create and forward the new caller-owned map through bounding and tolerance settings.

- [x] **Step 2: Thread one projection-gap map through the existing import scope**

Create the map beside `toleranceCache` and pass it through root-scope collection, document scope, bounding-box gap options, document
settings, and free-shape settings. Do not introduce module-global model-result storage.

- [x] **Step 3: Cache only the invariant direct nearest-projection result**

Key by exact edge id, pcurve identity, resolved owner-surface identity, and exact trimmed parameter endpoints, excluding linear deflection.
Store the unscaled `resolveProjectedBsplineEdgeBoundingGap` result, then apply the existing `1 + 1e-5` multiplication after every hit or miss.
Do not cache endpoint-pcurve gating or the final tolerance pair in this new map.

- [x] **Step 4: Run focused GREEN, replay coverage, and exact tork smoke**

Require cache tests, performance contracts, uncertainty/context tests, the established replay baseline, and the locked tork digest and geometry.

- [x] **Step 5: Retain only a repeatable 10% median win**

Compare three isolated exact imports with `33.519 s`; profile and revert if the median is not at least 10% faster.

- [x] **Step 6: Format, check, and commit**

```bash
git commit -m "perf: reuse exact b-spline projection gaps"
```

#### Exact Projected-Gap Reuse Results

The cache-reuse RED retained two deflection-dependent final tolerance entries but observed zero raw projected-gap entries; the wiring RED found
no import-owned projection-gap map. The retained implementation creates one map per mesh build, forwards it through every existing settings
pass, and keys only the unscaled direct nearest-projection measurement by edge, pcurve, owner surface, and exact signed-zero-aware range.
Endpoint gating and final tolerances remain uncached by the new map.

All 43 focused cache, context, uncertainty, and performance-contract tests passed. The structured replay oracle remained at 14 passes and
the same 11 known pre-existing parity failures. The exact tork smoke took `24.440 s`; the three isolated runs took `24.461 s`, `24.777 s`,
and `25.195 s`, for a median of `24.777 s`. Every run preserved the locked digest and geometry. This stage improves the retained `33.519 s`
median by 26.1%, and the combined improvement from the `57.029 s` baseline is 56.6%.

The retained exact profile completed in `24.821 s` at
`/tmp/comparison-tork-after-projected-gap-cache.KqqShG/CPU.20260715.203412.16722.0.001.cpuprofile`. The remaining direct projected-gap pass is
`9.135 s` inclusive and face sampling is `8.894 s`; both repeatedly project distinct points onto the same surface. Every projection rebuilds
the same rectangular coarse surface-point grid even though only the target point and its distance ranking change. Surface point evaluation,
compiled-control accumulation, and prepared-grid work now contribute about `4 s` of aggregate self time.

---

### Task 4H: Reuse Exact Rectangular Projection Grids Per Surface Scope

The global coarse search uses identical U/V bounds, sample counts, parameter arrays, and evaluated surface points for every default projection
inside one operation scope. Cache only the most recent exact rectangular grid on the surface evaluation entry. Each target still performs its
own distance ranking, seed ordering, Newton solve, iso refinement, and final selection.

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs`
- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact last-grid and integration contracts**

Require signed-zero-aware exact bounds, exact integer sample counts, one last-grid entry per surface, surface isolation, and stable internal grid
identity. Require the rectangular coarse search to consult and populate that context entry.

- [x] **Step 2: Add one exact last-grid slot to each surface entry**

Store U start/end/count, V start/end/count, and the immutable internal `{uParameters, vParameters, points}` object. Match numeric bounds with
`Object.is`, so signed zero remains distinct. Replacing the slot must make the previous key unavailable; do not add a multi-grid collection.

- [x] **Step 3: Reuse only coarse surface values, not target-dependent ranking**

On a miss, construct parameters and evaluate points with the existing statements, then store the result. On a hit, reuse the same arrays and
points. Keep the complete nested distance loop and `registerCoarseSeed` calls unchanged for every target point.

- [x] **Step 4: Run focused GREEN, replay coverage, and exact tork smoke**

Require context, prepared-grid, uncertainty, performance, replay, and locked tork exactness gates.

- [x] **Step 5: Retain only a repeatable 10% median win**

Compare three isolated exact imports with `24.777 s`; profile and revert if the median is not at least 10% faster.

- [x] **Step 6: Format, check, and commit**

```bash
git commit -m "perf: reuse exact b-spline projection grids"
```

#### Rejected Exact Projection Grid Results

The exact last-grid and integration contracts failed before implementation, then all 36 focused context, prepared-grid, uncertainty, and
performance tests passed with the experiment. The locked tork digest and geometry also remained exact. The smoke took `24.157 s`, however,
and the diagnostic profile took `24.346 s`, only about 2.5% below the retained `24.777 s` median and far short of the 10% retention bar.

The diagnostic profile at
`/tmp/comparison-tork-projection-grid-rejected.AXGzUO/CPU.20260715.203825.18952.0.001.cpuprofile` showed compiled-control point work falling only
from `1.719 s` to `1.446 s`; derivative, curve, iso, and ranking costs remained dominant. The grid cache, integration, and tests were fully
reverted. No production or test change from this experiment is retained.

---

### Task 4I: Prepare Exact Curve Spans And Flatten Rational Derivative Conversion

The retained profile attributes about `3.2 s` of aggregate self time to cached curve evaluation: rational derivative conversion, public curve
derivative dispatch, span polynomial setup, Bohm conversion, and polynomial evaluation. Iso-curve Newton repeatedly evaluates the same curve
descriptor and span, but `evaluateBsplineCurveCachedDerivatives` rebuilds poles, local knots, Bohm coefficients, and span scaling on every
parameter. Its rational Cartesian conversion also allocates and maps several temporary arrays.

**Files:**

- Modify: `src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs`
- Create: `test/src/mesh/bspline-curve-cache.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact curve-cache and scalar-conversion contracts**

Cover non-rational and rational degrees 1, 2, 3, and 5 across interior parameters, exact domain boundaries, multiple spans, repeated calls,
separate equal curve descriptors, and replacement control/knot/weight arrays. Require exact derivative arrays and source-level prepared-span
reuse without slice/map-based rational conversion.

- [x] **Step 2: Prepare immutable span coefficients per curve identity**

Use a `WeakMap` keyed by the curve descriptor. Guard the descriptor entry with control-point, knot-vector, and weight array identities plus
degree; replace the entry when any guard changes. Cache span start/length, dimension, degree, and coefficients by exact span index. Let the
curve-key lifecycle bound storage and do not cache failed preparations.

- [x] **Step 3: Preserve exact evaluation order on hits and misses**

Build every coefficient with the existing pole, knot, Bohm, and scale statements on a miss. On every call, evaluate the same polynomial,
apply derivative scaling in the same nested order, and retain the exact boundary fallback. Do not cache target parameters or returned arrays.

- [x] **Step 4: Flatten rational Cartesian derivative assembly**

Replace `Array.from`, `slice`, and `map` in the rational cached-curve conversion with explicit point, first derivative, and second derivative
arrays. Preserve each axis expression and arithmetic grouping exactly.

- [x] **Step 5: Run focused GREEN, replay coverage, and exact tork smoke**

Require the new curve matrix, curve rails, context, uncertainty, performance, replay, and locked tork exactness gates.

- [x] **Step 6: Retain only a repeatable 5% median win**

Compare three isolated exact imports with `24.777 s`; profile and revert if the median is not at least 5% faster.

- [x] **Step 7: Format, check, and commit**

```bash
git commit -m "perf: prepare exact b-spline curve spans"
```

#### Prepared Curve Span Results

The source RED failed on the absent prepared-span cache and slice/map-based rational conversion. The retained implementation guards each
weak curve entry by the control-point, knot-vector, and weight array identities plus normalized degree, caches only successful span
preparations, and still creates fresh derivative arrays for every parameter evaluation. The rational converter preserves the existing axis
expressions explicitly.

All 37 focused curve-matrix, Moon Buggy rail-precision, context, uncertainty, and performance-contract tests passed. The structured replay
oracle remained at 14 passes and the same 11 known pre-existing parity failures. The exact tork smoke took `23.935 s`; the three isolated
runs took `23.213 s`, `23.215 s`, and `23.254 s`, for a median of `23.215 s`. Every run preserved the locked digest and geometry. This stage
improves the retained `24.777 s` median by 6.3%, and the combined improvement from the `57.029 s` baseline is 59.3%.

---

### Task 4J: Evaluate Only The Required Surface-Cache Derivative Triangle

The retained profile attributes about `3.0 s` of aggregate self time to cached surface derivative evaluation and its polynomial helper. A
second-order tensor evaluation currently computes all nine U/V derivative pairs even though the returned state consumes only the six pairs
whose total order is at most two. The three-component U pass also uses the generic dimension loop and allocates derivative rows that are
discarded immediately.

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact arithmetic and source contracts**

Lock cached derivative states for non-rational degree-one, degree-two, and multi-span synthetic surfaces at derivative orders zero through
two. Require a dedicated three-component Horner helper and decreasing U derivative orders for successive V derivative rows.

- [x] **Step 2: Add an exact three-component polynomial helper**

Execute the existing value, first-derivative, and second-derivative Horner statements in the same degree and axis order, but use explicit
three-entry arrays and axis statements instead of the generic dimension loop. Retain the generic helper for the variable-width V pass.

- [x] **Step 3: Evaluate only the triangular derivative pairs**

For V derivative order `vOrder`, request U derivatives only through `maxDerivativeOrder - vOrder`. Preserve all required arithmetic and
the existing returned point/tangent/second-derivative arrays exactly. Do not change projection tolerances, Newton decisions, or public return
shapes.

- [x] **Step 4: Run focused GREEN, replay coverage, and exact tork smoke**

Require the surface-context and performance contracts, uncertainty/projection tests, unchanged structured replay debt, and the locked tork
digest and geometry.

- [x] **Step 5: Retain only a repeatable 5% median win**

Compare three isolated exact imports with `23.215 s`. Revert the production and test experiment if the median is not at least 5% faster.

- [x] **Step 6: Format, check, record, and commit**

```bash
git commit -m "perf: specialize b-spline surface derivative triangles"
```

#### Surface Derivative Triangle Results

The source RED failed because cached surface derivatives still mapped every V derivative row through the full requested U derivative order.
The numeric regression tests caught an error in the four-component rational surface path. The general evaluator still handles rational points. Only non-rational spans with three components use the specialized evaluator.

All 35 focused surface-context, uncertainty, projection, and performance-contract tests passed. The structured replay oracle retained the
same established failure family. The exact tork smoke took `21.804 s`; the three isolated runs took `22.020 s`, `22.225 s`, and `22.023 s`,
for a sorted median of `22.023 s`. Every run preserved the locked digest and `88 / 11,929 / 10,609` geometry. This stage improves the retained
`23.215 s` median by 5.1%, and the combined improvement from the `57.029 s` baseline is 61.4%.

---

### Task 4K: Share setup for point and derivative evaluation during projection

The retained profile attributes `4.758 s` inclusive to computing projection derivatives. At an interior Newton step, the evaluator computes a point and derivatives through second order. The algorithm then replaces that point with one evaluated separately, because the two arithmetic paths round differently. The second call repeats UV normalization, span lookup, context resolution, polynomial lookup and result allocation.

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact combined-state and source contracts**

For derivative orders zero through two, require a combined cached projection state to equal the existing derivative state with only its point
replaced by the separately evaluated point. Cover rational and non-rational surfaces, multiple spans, boundary samples and interior samples. Require the projection
resolver to consume the combined API without a second public cached-point call on the interior path.

- [x] **Step 2: Resolve UV, spans, context, and polynomial entry once**

Move the shared setup behind one private evaluator used by both the unchanged public derivative-state function and the new projection-state
entry point. Preserve all null/fallback behavior and the public derivative-state return shape.

- [x] **Step 3: Evaluate the point from the resolved polynomial span**

Preserve the order of local-coordinate division and Horner evaluation for the selected span. At order zero, reuse the ordinary point. At higher orders, replace only the returned point and preserve every derivative and scale factor.

- [x] **Step 4: Run focused GREEN, replay coverage, and exact tork smoke**

Require exact combined-state tests, projection/uncertainty contracts, unchanged replay debt, and the locked tork digest and geometry.

- [x] **Step 5: Retain only a repeatable 5% median win**

Compare three isolated exact imports with `22.023 s`; revert if the median is not at least 5% faster.

- [x] **Step 6: Record results and commit**

```bash
git commit -m "perf: share b-spline projection derivative setup"
```

#### Rejected Shared Projection Setup Results

The exact combined-state RED failed on the missing shared API and the projection resolver’s second public cached-point call. The experiment
then passed all 37 focused context, projection, uncertainty, and performance-contract tests. Its exact tork runs took `21.628 s`,
`21.354 s`, and `21.359 s`, for a median of `21.359 s`. Every run preserved the locked digest and geometry, but the 3.0% improvement from
`22.023 s` missed the 5% retention gate, so the production and test changes were reverted.

A diagnostic attempt to skip the 48-step golden-section search and seed the existing curve Newton solve from the coarse minimum completed in
`18.110 s`, but changed the digest to `1a530d023bf80966db4645f6ecc2b5b8fba4a11c0791aea91a221131483110be` and geometry to
`88 / 11,937 / 10,613`. That non-exact shortcut was immediately reverted and is not retained.

---

### Task 4L: Specialize Common Complete Control-Block Degree Pairs

The retained profile attributes `1.568 s` self time to complete compiled-control point accumulation. The generic kernel still reloads dynamic
degree bounds and executes nested loop control for every point. The active surface family is structurally dominated by low-degree rational
tensor products, so static kernels can preserve every multiply/add statement while removing dynamic loop dispatch.

**Files:**

- Create: `src/brep/surfaces/analytic-surfaces/bspline-primitives/complete-bspline-control-block-point.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Create: `test/src/mesh/complete-bspline-control-block-point.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact randomized kernels and source contracts**

For non-rational `1x1` and rational `1x2`, `2x1`, `2x2`, `3x2`, and `3x3` complete blocks, compare every returned coordinate with a copy of
the existing U-outer/V-inner reference loop using `Object.is` semantics across deterministic randomized inputs. Require the complete-block
path to consult the static dispatcher before its generic fallback.

- [x] **Step 2: Add static low-degree complete-block kernels**

Use explicit scalar accumulators and one explicit basis/XYZ/denominator update per control in the original U-outer/V-inner order. Preserve
the exact `uBasis * vBasis * weight`, coordinate multiplication, addition, denominator guard, and division statements. Return `null` for an
unsupported degree/rationality combination.

- [x] **Step 3: Dispatch before the unchanged generic complete-block loop**

Pass only degrees, prepared basis rows, compiled values, and weights into the focused module. Return a specialized result when present;
otherwise execute the existing complete and incomplete kernels without modification.

- [x] **Step 4: Run focused GREEN, replay coverage, and exact tork smoke**

Require randomized exact oracles, context/projection/uncertainty contracts, unchanged replay debt, and the locked tork digest and geometry.

- [x] **Step 5: Retain only a repeatable 5% median win**

Compare three isolated exact imports with `22.023 s`; revert if the median is not at least 5% faster.

- [x] **Step 6: Record results and commit**

```bash
git commit -m "perf: specialize complete b-spline degree pairs"
```

#### Rejected Complete Degree Kernel Results

The module and source RED failed on the absent static dispatcher. The implementation then passed 12,000 exact randomized kernel cases plus
all focused context and performance contracts, and every complete-model run preserved the locked digest and geometry. The three isolated
tork runs took `21.024 s`, `21.420 s`, and `21.532 s`, for a median of `21.420 s`, only 2.7% below `22.023 s`.

The diagnostic exact profile at `/tmp/comparison-tork-degree-kernels.TNIzc2/CPU.20260715.213133.58835.0.001.cpuprofile` attributed about `0.88 s`
self time to the new static helpers while the generic control-block function retained `0.51 s`, compared with `1.57 s` in the retained
profile. Dispatch and helper overhead therefore consumed most of the loop reduction. The module, integration, and tests were reverted.

---

### Task 4M: Reuse Exact Fixed-Axis State Across Iso Searches

The retained profile spends `9.423 s` inclusive in iso-line projection, with `2.925 s` in the 48-step golden refinement and `6.761 s`
inclusive in scalar surface-point evaluation across the whole projection path. Every point on one iso repeats normalization, span lookup,
context lookup, and basis-cache lookup for the unchanged fixed parameter.

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`
- Modify: `test/src/mesh/prepared-bspline-surface-grid.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact fixed-axis and source contracts**

For rational/non-rational degrees 1, 2, 3, 5, and 11 plus periodic parameters, require a point evaluated with one prepared fixed-axis state
to match repeated scalar `evaluateBsplineSurfacePoint` calls coordinate-for-coordinate. Require iso coarse, closure, and golden-distance paths
to consume the prepared state.

- [x] **Step 2: Add one exact prepared-fixed-axis evaluator**

Reuse the existing prepared axis state for the fixed parameter. For each variable parameter, preserve the scalar path's clamp/periodic
normalization, span lookup, exact basis-cache resolution, U/V orientation, compiled-control lookup, and point accumulation statements.

- [x] **Step 3: Thread the state through one complete iso search**

Prepare the fixed state once after resolving the clamped fixed value. Use it for closure endpoint points, the unchanged coarse sample loop,
all unchanged golden-section distance calls, and the final surface-point fallback. Do not change sample counts, brackets, iteration counts,
curve Newton behavior, comparisons, or returned UV/distance values.

- [x] **Step 4: Run focused GREEN, replay coverage, and exact tork smoke**

Require exact prepared-state tests, context/projection/uncertainty contracts, unchanged replay debt, and the locked tork digest and geometry.

- [x] **Step 5: Retain only a repeatable 5% median win**

Compare three isolated exact imports with `22.023 s`; revert if the median is not at least 5% faster.

- [x] **Step 6: Record results and commit**

```bash
git commit -m "perf: reuse exact b-spline iso axis state"
```

#### Exact Fixed-Axis Iso Results

The prepared-axis and source RED failed on the absent fixed-axis evaluator and scalar iso path. The implementation passed all 40 focused
prepared-grid, context, projection, uncertainty, and performance-contract tests. The structured replay oracle remained exactly 14 passes
and the same 11 known failures.

The exact tork smoke took `19.160 s`; the three isolated runs took `19.635 s`, `19.345 s`, and `19.700 s`, for a sorted median of
`19.635 s`. Every run preserved the locked digest and `88 / 11,929 / 10,609` geometry. This stage improves the retained `22.023 s` median
by 10.8%, and the combined improvement from the `57.029 s` baseline is 65.6%.

---

### Task 4N: Prune Unused Surface Derivatives And Reuse One Iso Curve

The post-fixed-axis profile still attributes `1.530 s` of self time to the direct surface derivative evaluator. For derivative order two it
accumulates the full `3x3` U/V derivative square even though the public state exposes only the six entries whose total order is at most two.
The same profile attributes another `0.433 s` of self time to iso-curve pole construction, which is performed independently by extension
tolerance and Newton iteration on the curve inside one iso projection.

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact derivative and one-iso source contracts**

Require order-two contextual and context-free derivative results to remain coordinate-for-coordinate equal on non-rational, rational,
multi-span, boundary, and interior surfaces. Require the direct accumulation loops to cap V derivative order by the remaining total order,
and require one iso descriptor to be resolved in `projectPointToBsplineSurfaceIsoLine` and passed to both tolerance and curve Newton.

- [x] **Step 2: Accumulate only the observable derivative triangle**

Retain the existing derivative buffer layout and every accumulation statement for `D00`, `D10`, `D01`, `D20`, `D11`, and `D02`, but stop
each inner derivative loop at `min(maxVDerivativeOrder, requestedOrder - uOrder)`. Do not reorder control-point traversal or arithmetic for
any retained derivative.

- [x] **Step 3: Resolve one exact iso descriptor per iso projection**

Build the existing iso pole descriptor once after the fixed value is clamped. Pass that descriptor as an optional internal parameter to the
unchanged tolerance and curve-Newton functions. Preserve their public signatures and fallbacks when no prepared descriptor is supplied.

- [x] **Step 4: Run focused GREEN, replay coverage, and exact tork smoke**

Require exact derivative/context tests, performance source contracts, projection/uncertainty coverage, unchanged replay debt, and the locked
tork digest and geometry.

- [x] **Step 5: Retain only a repeatable 5% median win**

Compare three isolated exact imports with `19.635 s`; revert both production changes if the combined median is not at least 5% faster.

- [x] **Step 6: Record results and commit**

```bash
git commit -m "perf: trim exact b-spline projection derivatives"
```

#### Rejected Direct Derivative And Iso Descriptor Results

The exact derivative locks and source contracts failed before implementation, then all 39 focused context, projection, uncertainty,
prepared-grid, and performance tests passed. The structured replay suite retained exactly the same 11 known failures. The exact tork smoke
completed in `19.254 s`; three isolated runs took `19.061 s`, `20.645 s`, and `19.571 s`, for a sorted median of `19.571 s`. Every run
preserved the locked digest and `88 / 11,929 / 10,609` geometry, but the 0.3% median improvement from `19.635 s` missed the 5% retention
gate. The production and test changes were therefore reverted.

---

### Task 4O: Reuse the initial point in Newton iteration

The projection solver evaluates the initial point, then computes first and second derivatives at the same UV coordinates. For a cached span, both operations use the same point. The second lookup repeats the initial evaluation before the parameters change.

The point evaluator also allocates a six-vector derivative record and discards the five zero derivative vectors. A direct point calculation can avoid those allocations.

**Files:**

- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `test/src/mesh/analytic-surface-projection.test.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact seed-reuse and fallback contracts**

Check that Newton iteration produces identical results on rational and non-rational surfaces, at boundaries and when caching is unavailable. Reuse the initial point only for the first derivative evaluation at those same UV coordinates. A `null` cache result must take the existing order-zero projection path. Test the direct point calculation on multi-span, periodic and degenerate inputs as well. Verify that it allocates no derivative record.

- [x] **Step 2: Evaluate the cached point directly**

Reuse the same UV normalization, span lookup, polynomial entry, local-coordinate division, V-then-U Horner order, rational denominator guard,
and coordinate division as derivative order zero. Return the point array directly without allocating tangent and second-derivative vectors.

- [x] **Step 3: Resolve the seed cached point once**

Evaluate `evaluateBsplineSurfaceCachedPoint` once at the clamped seed. When it returns a point, use that exact array for `firstDistance` and
for the initial evaluation of the second derivatives. When it returns `null`, call the existing order-zero projection-state path without change.

- [x] **Step 4: Add an optional exact point override to the private projection-state wrapper**

Reuse the provided point only for the first derivative calculation at the unchanged seed parameters. After a Newton step, return to the ordinary cached point evaluator. Do not alter derivative selection, iteration counts, stops, comparisons, UV updates, or fallback behavior.

- [x] **Step 5: Run focused GREEN, replay coverage, and exact tork smoke**

Require exact projection contracts, unchanged replay debt, and the locked tork digest and geometry.

- [x] **Step 6: Retain only a repeatable 5% median win**

Compare three isolated exact imports with `19.635 s`; revert if the median is not at least 5% faster.

- [x] **Step 7: Record results and commit**

```bash
git commit -m "perf: reuse exact b-spline newton seed points"
```

#### Newton seed reuse and cached point evaluation results

The source contracts failed on the duplicate seed evaluations and derivative-state-backed cached point API. The implementation passed all
44 focused exact context, projection, uncertainty, prepared-grid, and performance tests. The structured replay suite retained precisely the
same 11 known failures. The exact tork smoke after both changes completed in `18.655 s`; three isolated runs took `18.322 s`, `18.497 s`,
and `18.499 s`, for a sorted median of `18.497 s`. Every run preserved the locked digest and `88 / 11,929 / 10,609` geometry. This stage
improves the retained `19.635 s` median by 5.8%, and the combined improvement from the `57.029 s` baseline is 67.6%.

The exact post-stage profile completed in `18.745 s` at
`/tmp/comparison-tork-after-newton-seed.JEwnKn/CPU.20260715.215200.75090.0.001.cpuprofile`. Cached derivative-state self time fell from `1.792 s`
to `0.147 s`; the dedicated cached point evaluation path now accounts for `1.104 s`. The leading remaining exact families are complete control-block
points (`1.615 s`), direct surface derivatives (`1.508 s`), fixed-cache reads (`1.504 s`), cached point evaluation (`1.104 s`), and fixed-axis iso points
(`1.092 s`).

---

### Task 4P: Cache Exact Iso Projection Results Inside One Operation

Diagnostic exact-key instrumentation observed `428,810` iso-line projections during one tork import. Only `344,390` keys were unique, so
`84,420` calls (19.7%) repeated the same surface identity, point coordinates, fixed axis/value, precision, and bound-extension mode. A
point-reference-only cache would recover just `35,339` calls; exact coordinate keys are required to capture the full structural reuse.

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs`
- Modify: `src/brep/surfaces/bspline/projection/surface-projection.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing exact cache and source contracts**

Require surface-local boundary-iso entries to distinguish signed-zero point coordinates, fixed axis/boundary side, resolved precision, and
extension mode; return owned UV arrays; clear at the configured bound; and stay isolated by surface. Require the iso projector to query only
after clamping the fixed parameter and resolving precision, then store both refined and coarse-fallback results. Require prepared fixed-axis
states to carry the exact opposite-axis basis cache used by every repeated variable sample.

- [x] **Step 2: Add one bounded exact iso cache to the operation-scoped surface entry**

Use point-first nested numeric maps with the existing signed-zero coordinate normalization for point X/Y/Z and precision. Key fixed axis,
lower/upper boundary side, and extension mode in fixed branches. Bound entries by a dedicated injectable operation limit (default `16,384`)
and clear before inserting beyond it. Store and return owned two-coordinate UV arrays so callers cannot mutate cache state.

- [x] **Step 3: Cache complete iso projection results without changing arithmetic**

Resolve the active surface entry, clamped fixed value, resolved precision, and normalized extension mode before the existing search. Return
an exact hit immediately. On a miss, prepare the opposite-axis basis cache once, resolve one exact iso descriptor for tolerance and curve
Newton, execute the unchanged closure, coarse scan, golden search, comparisons, and fallback, then store the final UV/distance result.

- [x] **Step 4: Run focused GREEN, replay coverage, and exact tork smoke**

Require cache isolation/ownership tests, exact projection contracts, unchanged replay debt, and the locked tork digest and geometry.

- [x] **Step 5: Retain only a repeatable 5% median win**

Compare three isolated exact imports with `18.497 s`; revert if the median is not at least 5% faster.

- [x] **Step 6: Record results and commit**

```bash
git commit -m "perf: cache exact b-spline iso projections"
```

#### Exact Boundary-Iso Cache Results

The cache/source contracts failed before implementation, then all 47 focused context, projection, uncertainty, prepared-grid, and
performance tests passed. The structured replay suite retained exactly the same 11 known failures. Exact-key diagnostics counted `428,810`
iso-curve evaluations and `84,420` repeats overall. Domain-boundary isos accounted for `313,565` calls and `69,237` repeats, retaining 82% of possible
hits while avoiding `115,245` dynamic-iso lookups. The implementation therefore caches only structurally exact lower/upper boundary isos,
uses point-first numeric keys, carries the opposite-axis basis cache in prepared state, and resolves one iso descriptor per cache miss.

The exact smoke completed in `17.103 s`; three isolated runs took `17.212 s`, `17.270 s`, and `17.398 s`, for a sorted median of `17.270 s`.
Every run preserved the locked digest and `88 / 11,929 / 10,609` geometry. This stage improves the retained `18.497 s` median by 6.6%, and
the combined improvement from the `57.029 s` baseline is 69.7%.

The exact post-stage profile completed in `17.644 s` at
`/tmp/comparison-tork-after-iso-cache.iIWNvN/CPU.20260715.221719.90944.0.001.cpuprofile`. No single safe micro-kernel dominates: the leading self
families are complete control-block points (`1.548 s`), direct surface derivatives (`1.433 s`), fixed-cache reads (`1.370 s`), cached point evaluation
(`1.109 s`), fixed-axis iso points (`0.918 s`), and rectangular coarse projection (`0.826 s`).

---

### Task 5: Tork Acceptance And Ordered Handoff

**Files:**

- Modify: `docs/plans/2026-07-15-tork-near-wasm-implementation.md`

**Interfaces:**

- Consumes: every retained `tork.stp` stage.
- Produces: full exactness/performance evidence and the authoritative `st203-bapl.stp` next-stage profile.

- [x] **Step 1: Run the complete src suite**

```bash
npm run test:src
```

Expected: all new tests pass and the inherited failure/skip/TODO counts do not increase.

- [x] **Step 2: Re-run every earlier locked performance model once**

Original import measurement for `moon_buggy.stp`, `piston.stp`, `mycami2.stp`, `nasty_cheese.stp`, `ph4m3-st.stp`, `st203-bapl.stp`, `tork.stp` (`79b3499ecd01:docs/plans/2026-07-15-tork-near-wasm-implementation.md#L1492`)

Expected: all known digests and geometry counts remain exact; no repeated median regression above 5% is introduced.

- [x] **Step 3: Capture final tork profile and browser ratio**

Capture one exact CPU profile and three clean single-model browser runs. Record `src` and WASM active medians, ratio, exact result data,
and top remaining self-time families.

- [x] **Step 4: Decide the next exact tork stage from evidence**

If `tork.stp` remains above `2x` WASM and fixed cache `get`/`set` plus duplicate basis/derivative leaves remain a top-three self-time family,
write the separately approved exact-cache-leaf task from the design and execute it with TDD before advancing. Otherwise retain the current
result and advance.

- [x] **Step 5: Profile st203-bapl from the retained commit**

Original CPU profile command for `st203-bapl.stp` (`79b3499ecd01:docs/plans/2026-07-15-tork-near-wasm-implementation.md#L1513`)

Expected: exact digest `e1785dae12090e53e397553b2574b18f6c26b06aab8265162d3e8fba46858f0f` and geometry `63 / 15,238 / 12,840`.

- [x] **Step 6: Record results and commit**

```bash
git add docs/plans/2026-07-15-tork-near-wasm-implementation.md
git commit -m "docs: record tork performance gates"
```

#### Final Tork Acceptance Results

The complete `src` suite passed all 26 test files with five unchanged TODO tests and no failures. The locked follow-up models all retained
their exact complete-result digests and geometry:

| Model              | Active time | Meshes | Triangles | Vertices | Complete-result SHA-256                                            |
| ------------------ | ----------: | -----: | --------: | -------: | ------------------------------------------------------------------ |
| `moon_buggy.stp`   |  `24.091 s` |      1 |    15,512 |    9,192 | `4170996ba12e05af41fc4919cb4ac95ae61dd3fcabed37d2159084d7015d78ba` |
| `piston.stp`       |   `2.860 s` |      7 |     4,901 |    3,674 | `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc` |
| `mycami2.stp`      |   `0.138 s` |      1 |     2,192 |    1,751 | `d6d686ad018fa535932700f98cd69741bd7c517b431acf246a877bcf968f7c59` |
| `nasty_cheese.stp` |   `0.696 s` |      1 |    33,669 |   28,676 | `7740670210de9af572e79b47b5a448a6f9d1dc7dba1604b766b35e7368822291` |
| `ph4m3-st.stp`     |  `11.209 s` |      1 |     4,248 |    2,572 | `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d` |
| `st203-bapl.stp`   |  `22.000 s` |     63 |    15,238 |   12,840 | `e1785dae12090e53e397553b2574b18f6c26b06aab8265162d3e8fba46858f0f` |
| `tork.stp`         |  `19.446 s` |     88 |    11,929 |   10,609 | `6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5` |

The final exact profile remains the retained `17.644 s` run at
`/tmp/comparison-tork-after-iso-cache.iIWNvN/CPU.20260715.221719.90944.0.001.cpuprofile`. Three clean browser reloads measured `src` at
`14.85 s`, `14.81 s`, and `14.81 s`, for a `14.81 s` median. WASM measured `1.02 s` in all three runs, for a `1.02 s` median and a
`14.52x` final ratio. Every run produced 2/2 ready cards and zero browser warnings or errors. Browser active time is 73.0% below the
`54.90 s` starting median; the exact Node median is 69.7% below its `57.029 s` baseline.

Tork remains above the `2x` north star, but the final profile no longer satisfies the planned exact-cache-leaf trigger. Fixed-cache reads
remain one of several similarly sized leaves, while writes are outside the leading cluster; the prior exact-leaf experiment regressed the
complete model and a measured second-entry shortcut could recover only 0.6% of lookups. No remaining single arithmetic-preserving stage is
large enough to meet the 5% retention gate. The ordered pass therefore retains the exact 73.0% browser reduction and advances to
`st203-bapl.stp` rather than trading output parity for a smaller apparent time.

The first exact `st203-bapl.stp` profile from the retained commit completed in `21.203 s` with the locked digest and
`63 / 15,238 / 12,840` geometry. It was written to
`/tmp/comparison-st203-near-wasm-before.lchJMy/CPU.20260715.223009.763.0.001.cpuprofile`. The leading aggregate self-time families are
control-block surface points (`3.748 s`), cached basis resolution (`1.587 s`), indexed structured-grid candidate construction (`1.367 s`),
general surface derivatives (`1.274 s`), garbage collection (`1.132 s`), basis derivatives (`0.822 s`), basis values (`0.769 s`), and fixed
cache reads/writes (`0.733 s` / `0.624 s`). This is the authoritative handoff profile for the next ordered model.
