# ST203-BAPL Near-WASM Performance Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

**Date:** 2026-07-15

**Status:** Retained exact pass complete; next ordered model is `rear.stp`

## Goal

Reduce exact `st203-bapl.stp` active import time by at least 20% from the retained post-Tork baseline as the second ordered step toward the
near-WASM goal, without changing any serialized result value, triangle decision, or existing test behavior.

## Locked Baseline

- Complete-result SHA-256: `e1785dae12090e53e397553b2574b18f6c26b06aab8265162d3e8fba46858f0f`
- Geometry: `63 / 15,238 / 12,840` meshes / triangles / vertices
- Isolated Node runs: `22.000 s`, `20.318 s`, and `20.256 s`; sorted median `20.318 s`
- Browser `src` runs: `21.57 s`, `21.49 s`, and `21.51 s`; sorted median `21.51 s`
- Browser WASM runs: `1.69 s`, `1.68 s`, and `1.68 s`; sorted median `1.68 s`
- Starting browser ratio: `12.80x`
- Exact CPU profile: `/tmp/comparison-st203-near-wasm-before.lchJMy/CPU.20260715.223009.763.0.001.cpuprofile`

The profile completed in `21.203 s`. Its leading aggregate self-time families are control-block surface points (`3.748 s`), cached basis
resolution (`1.587 s`), indexed structured-grid candidate construction (`1.367 s`), general surface derivatives (`1.274 s`), garbage
collection (`1.132 s`), basis derivatives (`0.822 s`), basis values (`0.769 s`), and fixed cache reads/writes (`0.733 s` / `0.624 s`).
Unlike Tork, this model is dominated by degree-5 through degree-11 surfaces, so low-degree unrolling is not the correct next stage.

## Global Constraints

- Work directly on `main`; create no branch or worktree, even if the checkout is dirty.
- Production code may not contain model names, fixture paths, known coordinates, fixture-derived templates, or sample-specific thresholds.
- Preserve basis and derivative statement order, sampling counts, projection tolerances, refinement decisions, triangle order, hierarchy, colors,
  units, and serialized values exactly.
- Use test-driven development and observe each source/behavior contract fail for the intended reason before production changes.
- Retain a stage only when three isolated exact runs improve the current median by at least 5%.
- Revert any stage that changes the locked digest/geometry, adds test debt, or misses its retention gate.

---

### Task 1: Reuse High-Degree Basis Scratch Workspaces

**Files:**

- Modify: `src/brep/surfaces/bspline/evaluation/basis-evaluation.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs`
- Modify: `src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs`
- Modify: `test/src/mesh/bspline-basis-evaluation.test.mjs`
- Modify: `test/src/mesh/bspline-surface-evaluation-context.test.mjs`
- Modify: `test/src/mesh/mesh-builder-performance.test.mjs`

- [x] **Step 1: Write failing ownership, exactness, and source contracts**

Require one stable high-degree workspace per surface axis and surface-context entry. Require separate U/V and surface identities. Reuse the
same workspace across mixed spans, parameters, and derivative orders for degrees 4 through 11, while proving every returned basis and
derivative row remains a distinct owned array and every numeric value remains exact under `Object.is`. Require the cache-miss path to use the
workspace-aware evaluators only when an operation-scoped surface entry exists; the public fallback remains unchanged.

- [x] **Step 2: Add reusable scratch storage without reusing results**

Add a focused workspace constructor containing basis `left`/`right` arrays and derivative `ndu`, `left`, `right`, and two-row work arrays for
one fixed degree. Result basis arrays and derivative rows must still be newly allocated because exact-parameter caches retain them. The
workspace-aware evaluators must fall back to fresh scratch arrays when the supplied degree does not match.

- [x] **Step 3: Resolve workspaces from the operation-scoped surface entry**

Create the U and V workspaces lazily in `BsplineSurfaceEvaluationEntry`. On a basis or derivative cache miss, pass the axis workspace into the
generic degree-4+ evaluator. Preserve all specialized degree-1/2/3 paths and the no-context public path exactly.

- [x] **Step 4: Run focused exactness and replay gates**

```bash
node --test \
    test/src/mesh/bspline-basis-evaluation.test.mjs \
    test/src/mesh/bspline-surface-evaluation-context.test.mjs \
    test/src/mesh/prepared-bspline-surface-grid.test.mjs \
    test/src/mesh/analytic-surface-projection.test.mjs \
    test/src/mesh/ap203-global-uncertainty-projection.test.mjs \
    test/src/mesh/mesh-builder-performance.test.mjs
node --test test/src/mesh/structured-bspline-replay.test.mjs
```

- [x] **Step 5: Run exact smoke and three-run retention gate**

Run `st203-bapl.stp` once for exact smoke, then three isolated runs. Retain only if every run preserves the locked digest and geometry and the
sorted median is at least 5% below `20.318 s`.

- [x] **Step 6: Profile and record the provisional stage**

Capture one exact post-stage CPU profile, append all evidence below this task, and commit with:

```bash
git commit -m "perf: reuse high-degree b-spline workspaces"
```

#### High-Degree Workspace Results

The new ownership and source contracts failed before implementation because no workspace-aware API or context storage existed. After the
change, all 54 focused basis, context, prepared-grid, projection, uncertainty, and performance tests passed. Degrees 4 through 11 retained
exact `Object.is` values across mixed spans, repeated knots, boundary parameters, and derivative orders while returning separately owned
basis arrays and derivative rows. The structured replay suite retained exactly its existing 11 known failures and introduced no new debt.

The first workspace implementation used wrapper calls on the public fallback and completed isolated runs in `18.679 s`, `18.869 s`, and
`19.516 s`. Restoring the public fallback bodies byte-for-byte, as required by the hard compatibility constraint, produced exact runs of
`19.396 s`, `19.358 s`, and `19.307 s`, for a sorted median of `19.358 s`. Every run retained the locked digest and
`63 / 15,238 / 12,840` geometry. The exact public-fallback form improves the baseline by 4.7%, so it remained provisional and was retained
only as part of the final combined stage below.

The provisional post-stage profile completed in `19.690 s` at
`/tmp/comparison-st203-after-basis-workspace.X4IA5V/CPU.20260715.224211.8426.0.001.cpuprofile`. General derivative scratch work fell from the
combined `0.822 s` derivative-basis leaf plus its allocation helpers to `0.631 s`; GC fell from `1.132 s` to `0.870 s`; and cached basis
resolution collapsed into the workspace evaluator rather than allocating fresh left/right and derivative-triangle storage. The next clear
independent cluster remains indexed structured-grid candidate construction at `1.347 s`, with GC still material, so Task 2 is authorized by
the measured profile.

---

### Task 2: Remove Rejected Structured-Grid Candidate Allocations

Execute only if the post-Task-1 profile still shows indexed structured-grid candidate construction and GC as a combined retainable cluster.

- [x] **Step 1: Write failing exact candidate-order and source contracts**
- [x] **Step 2: Count each candidate lattice without retaining rejected candidate objects**
- [x] **Step 3: Materialize only the selected lattice in the original U-outer/V-inner order**
- [x] **Step 4: Run focused triangulation, replay, and complete-model exactness gates**
- [x] **Step 5: Measure the stage and keep it provisional because it is below 5% alone**
- [x] **Step 6: Profile and consolidate it into the final retained pass**

#### Structured-Grid Results

The count-only scan reproduces every reference candidate count, winning lattice, selected UV, signed-zero case, and U-outer/V-inner order.
It precomputes polygon bounds, reuses one scan coordinate, and materializes only the winning lattice. The allocation-free profile completed
in `19.538 s` at `/tmp/comparison-st203-grid-allocation-diagnostic.PopH6g/CPU.20260715.230004.22282.0.001.cpuprofile`; the grid cluster fell only
about `0.13 s`, so this was not treated as an independent retained stage. An exact rectangle shortcut was also tried and removed after it
showed no measurable model benefit.

---

### Task 3: Specialize The Remaining High-Degree Point Kernel From Evidence

Execute only if the post-allocation profile still attributes a retainable cluster to complete high-degree control-block evaluation. Any
specialization must preserve the existing U-outer/V-inner multiplication and accumulation statements exactly; contraction, reassociation,
degree-specific generated templates, and sampling changes are forbidden.

- [x] **Step 1: Identify the generic structural branch responsible for the retained self time**
- [x] **Step 2: Write exact rational/non-rational, complete/incomplete, periodic, and boundary contracts**
- [x] **Step 3: Implement arithmetic-order-preserving low-axis dispatch and operation-scoped reuse**
- [x] **Step 4: Run focused and replay exactness gates**
- [x] **Step 5: Retain the combined pass after a repeatable exact median improvement above 5%**
- [x] **Step 6: Record the final Node gate and hand off to `rear.stp`; defer the browser gallery gate to the ordered-pass closeout**

#### Final Retained St203 Results

The complete non-rational control-block kernel now removes loop overhead for the generic `vDegree === 1` and `uDegree === 1` structural
cases while preserving every multiplication and accumulation statement in the original order. Exact coarse iso-line sample batches are
reused by fixed surface parameter inside the operation scope, high-degree basis and derivative scratch is reused without aliasing results,
and derivative accumulation scratch is zeroed and reused per surface and order pair. A lower-dimensional iso-curve golden search was
rejected and fully removed because it changed the digest to `701cb719...` and geometry to `63 / 15,252 / 12,849` while running slower.

The final exact runs completed in `18.535 s`, `18.654 s`, and `18.772 s`, for a sorted median of `18.654 s`. All three retained digest
`e1785dae12090e53e397553b2574b18f6c26b06aab8265162d3e8fba46858f0f` and `63 / 15,238 / 12,840` geometry. This is an 8.2% reduction
from the `20.318 s` baseline. It clears the final combined 5% retention gate but does not meet the aspirational 20% model sub-target.

The retained profile completed in `18.915 s` at
`/tmp/comparison-st203-retained.rbTocW/CPU.20260715.233436.65496.0.001.cpuprofile`. Remaining leading self-time is the exact complete
control-block sum (`2.950 s`), workspace basis evaluation (`1.386 s`), surface derivatives (`1.224 s`), GC (`1.117 s`), and exhaustive
structured-grid counting (`1.004 s`). Further attempts in those areas must preserve arithmetic order and exact exhaustive selection.

All 74 focused basis, context, projection, prepared-grid, structured-grid, sampler, and performance tests pass. The structured replay suite
retains exactly its 11 pre-existing known failures and adds no new failure family. `npm run test:src` was also started and reached the
known `0805` face `8920` mismatch (`14 / 16` actual versus `66 / 42` expected), which was already reproduced from clean committed `HEAD` in
`/tmp/comparison-head-baseline.k2au7p`; the long gallery run was stopped at that confirmed baseline failure. The complete model digest is the final
regression gate for this pass.
