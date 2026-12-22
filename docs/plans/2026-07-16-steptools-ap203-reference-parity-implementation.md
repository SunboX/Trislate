# STEP Tools AP203 Reference Parity Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

> Historical implementation plan. The private boundary/seed producers and their manually scoped count contracts in Tasks 2–3 were superseded by [shared NURBS replay and physical-edge allocation](2026-10-19-reference-range-replay-cleanup.md). Current acceptance preserves the public reference guards and derives meshing from the full import context.

> **Scope:** Execute this plan in the current checkout. Derive each production rule from geometric or topological invariants and verify the corresponding trace. Fixture names and reference entity/face indexes belong only in tests and diagnostics.

**Goal:** Make every valid-reference `steptools-ap203` SRC result exactly match the WASM reference result, and make the five excluded bad-WASM models match all seven staged Autodesk Viewer images.

**Method:** Work mismatch-family by mismatch-family. For each family, capture the first divergent reference phase from the original release build, add a focused failing regression at that phase, implement the smallest general rule that mirrors the reference source, then re-run focused face parity before refreshing the whole gallery.

## Task 1: Record the reference state after the first trace capture

The traced geometry revision was `a6afd1c0e81026d9ffe85271d1c8bc5303aebc5c`. Temporary diagnostics covered NURBS parameter subdivision and deflection-controlled Delaunay refinement.

**Evidence to retain in the campaign notes:**

- WASM comparison build revision: `c540f316ba169a8735423746d7b0a39e9c2cc82a`.
- Periodic direct B-spline reference initial range: U knots `9`, V knots `7`.
- Reference analytical-filter range: U `33`, V `22`.
- The grid generated `726` candidate points. The classifier accepted `620` interior nodes.
- SRC before the fix: U `29`, V `22`; classifier-accepted interior nodes: `560`.

## Task 2: Add failing range-splitter regressions

**Files:**

- Modify `test/src/mesh/structured-bspline-replay.test.mjs`.
- Modify exports in `src/mesh/surface-sampler/direct-bspline-special-cases/reference-range-patches/reference-range-seed-uvs.mjs` only as needed to test an observable range phase.

**Tests:**

1. Assert that the NURBS range uses the boundary pcurve coordinates supplied to the classifier (`sample.uv`). A second 3D projection can select a different periodic branch.
2. Build the periodic direct B-spline boundary through the existing fixture helper and assert the pre-analytical continuity parameters match reference: U `9`, V `7`, with both U domain endpoints retained.
3. Collect the interior UV seeds after filtering and classification. Verify `620` accepted nodes, `31` unique interior U values and `20` unique interior V values.

**Red verification:**

```bash
node --test --test-name-pattern='reference range splitter uses classifier pcurve|reference periodic range parameters' test/src/mesh/structured-bspline-replay.test.mjs
```

Expected before implementation: the range source, initial parameter counts, and accepted-node count fail with the captured SRC values.

## Task 3: Initialize the range from the classifier boundary

**Files:**

- Modify `src/mesh/surface-sampler/direct-bspline-special-cases/reference-range-patches/reference-range-seed-uvs.mjs`.
- Modify `src/mesh/sampler/bspline/grids/trimmed-grid-controls.mjs` if the existing normal-estimation helper must be shared.
- Modify `src/mesh/sampler/bspline/direct-patches/range/range-direct-patches.mjs` only to remove dead separately projected range metadata if it is no longer consumed.

**Implementation:**

1. Derive the active NURBS range from the same evaluated pcurve UVs stored in the classifier boundary, matching edge discretization and mesh node insertion.
2. Include continuity-interval midpoints only when the general normal-estimation check reports an unstable interval grid, as determined by the interval subdivision test.
3. Keep the existing analytical filter responsible for recursive midpoint insertion. Do not force counts or encode periodic-model identifiers.
4. Update JSDoc and remove obsolete comments or metadata that describe the range obtained from a separate 3D projection.

**Green verification:**

Original regression checks (`79b3499ecd01:docs/plans/2026-07-16-steptools-ap203-reference-parity-implementation.md#L74`)

Expected: phase regressions pass and the four periodic direct B-spline faces match the comparison build.

## Task 4: Verify the first family and refresh the mismatch frontier

**Files:**

- Remove temporary JS debug fields when they are no longer needed.
- Update this plan or the design notes with the resulting mismatch counts.

**Verification:**

```bash
npm run test:src
```

The original check recorded mismatch families after 108/108 cards loaded for the archived AP203 gallery (`79b3499ecd01:test/testfiles/steptools-ap203`). The periodic direct B-spline faces had to match numerically.

## Task 5: Iterate every remaining valid-oracle mismatch family

For each remaining family in this order—boundary, geometry, span, then unpaired-face/serialization:

1. Select the earliest mismatching face and record SRC/WASM counts, bounds, area, and serialized arrays.
2. Trace the exact reference phase that first diverges: topology/pcurve input, range initialization, classifier frontier, surface-node generation, triangulation replay, deflection-control pass, or serialization.
3. Extend reference diagnostics only when existing traces cannot expose the deciding value.
4. Add a focused failing test for that phase.
5. Implement the geometric rule responsible for that decision.
6. Run the focused regression and its face-parity test.
7. Refresh the gallery and move to the next earliest family.

Do not combine independent hypotheses in one production change. If a change moves the divergence later without reaching parity, retain the verified improvement and trace the new first divergence.

## Task 6: Validate excluded bad-WASM models against still images

**Models:** `filler`, `piston`, `socks`, `st203-bapl`, and `tork`.

**References:** The seven staged Autodesk Viewer images per model and their camera calibration data.

For each model:

1. Capture SRC from the exact `front`, `right`, `left`, `back`, `top`, `bottom`, and `slightly_tilted` cameras used by the compare page.
2. Compare silhouette, holes, missing/extraneous faces, orientation, colors, and framing with the Autodesk Viewer still.
3. When a mismatch exists, trace it through the same reference/source-data pipeline. Do not tune toward the known-wrong WASM mesh.
4. Add a structural regression for the underlying importer behavior before changing production code.

## Task 7: Final acceptance

Run:

```bash
npm run test:src
npm test
git diff --check
git status --short
```

Then perform a fresh 108/108 browser run. Acceptance requires:

- Zero valid-oracle face-level geometry, boundary, span, or unpaired-face mismatches.
- No visible SRC/WASM rendering difference for valid references.
- All 35 excluded-model still-image views match their Autodesk references.
- No model-specific production branches, fixture strings, captured mesh templates, or per-model numeric tables.
