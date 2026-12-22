# Generic Surface Sampler Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

The [surface sampling design](2026-03-27-generic-surface-sampler-design.md) explains how shared edges, parameter rows and triangulation fit together.

**Goal:** Remove fixture-specific meshing data from `src/mesh/surface-sampler/` and replace it with generic structural meshing rules while preserving existing parity behavior as closely as possible.

**Architecture:** Keep the existing sampler entrypoints, but shift them onto shared generic helpers for edge retention, retained-parameter selection, and deterministic boundary/strip/polygon triangulation. Remove standalone mesh tables. Derive all retained samples and triangles from the geometry and record any pre-existing test failures separately.

**Tech Stack:** Node.js, ESM `.mjs`, built-in `node:test`, repo `npm run test:src` suite

---

### Task 1: Guardrails And Policy

**Files:**
- Modify: `AGENTS.md`
- Create: `test/src/mesh/surface-sampler-generic-guard.test.mjs`

- [ ] **Step 1: Write the failing anti-pattern tests**

Write a test that scans `src/mesh/surface-sampler/` production modules and fails when it finds:
- standalone face or strip template modules
- fixture identifiers in production meshing code comments or logic
- explicit template-oriented exports for exact reference point clouds or triangle tables

- [ ] **Step 2: Run the new guard test to verify it fails**

Run: `node --test test/src/mesh/surface-sampler-generic-guard.test.mjs`
Expected: FAIL because the original sampler still contains mesh tables and fixture-specific source text.

- [ ] **Step 3: Update policy text**

Tighten `AGENTS.md` so it explicitly bans fixture-specific coordinates, UV tables, triangle templates, and model-keyed logic in `src` production meshing code.

- [ ] **Step 4: Re-run the guard test after production cleanup begins**

Run: `node --test test/src/mesh/surface-sampler-generic-guard.test.mjs`
Expected: still FAIL until the template modules and embedded fixture-shaped data are removed.

### Task 2: Shared Generic Helpers

**Files:**
- Create: `src/mesh/surface-sampler/shared-edge-sampling.mjs`
- Create: `src/mesh/surface-sampler/generic-surface-signatures.mjs`
- Modify: `src/mesh/sampler/core.mjs`
- Modify: `src/mesh/sampler/sampling/overrides/index.mjs`

- [ ] **Step 1: Write focused helper tests**

Add tests that prove generic surface-sampler helpers:
- reuse the same sampled edge frontier across adjacent faces
- derive structural signatures from curve and surface shape rather than fixture identity
- stay deterministic under mirrored edge orientation

- [ ] **Step 2: Run the focused tests to verify they fail**

Run: `node --test test/src/mesh/surface-sampler-generic-guard.test.mjs test/src/mesh/surface-sampler-basic-fixtures.test.mjs`
Expected: FAIL because the new helpers do not exist yet.

- [ ] **Step 3: Implement shared generic helpers**

Build reusable helpers that:
- classify surfaces by geometric properties that determine the sampling algorithm
- compute shared retained edge points once per topological edge
- expose neutral APIs that existing samplers can consume without fixture-specific lookups

- [ ] **Step 4: Wire helpers into `buildMeshingSettings()`**

Update `core.mjs` so face samplers consume generic shared-edge sampling state instead of template-specific imports.

- [ ] **Step 5: Re-run focused tests**

Run: `node --test test/src/mesh/surface-sampler-basic-fixtures.test.mjs`
Expected: PASS for helper-facing behavior.

### Task 3: Replace Boundary And Rail Templates

**Files:**
- Modify: `src/mesh/sampler/bspline/rails/index.mjs`
- Modify: `src/mesh/sampler/extrusion/boundaries/index.mjs`
- Modify: `src/mesh/sampler/cylinder/targeted-cylinder-strips.mjs`
- Modify: `src/mesh/sampler/ruled-surfaces/boundaries/index.mjs`
- Modify: `src/mesh/sampler/ruled-surfaces/strips/index.mjs`
- Remove the standalone tables for linear extrusions, open bands and both cylindrical strip cases, including strips with one circular edge.

- [ ] **Step 1: Write targeted ruled-strip and boundary tests**

Add or tighten tests around:
- shared rail retention on linear-extrusion faces
- generic strip boundary budgets from structural signatures
- boundary-only triangulation on small ruled faces without template imports

- [ ] **Step 2: Run the targeted ruled-face tests to verify failure**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-27-generic-surface-sampler-implementation.md#L95`)
Expected: FAIL before the generic replacements are complete.

- [ ] **Step 3: Remove exact rail and boundary point templates**

Rewrite the ruled-face samplers so they derive retained rows, loop budgets, and stitched-strip columns from generic geometry and shared edge samples only.

- [ ] **Step 4: Delete the standalone ruled-face template modules**

Delete each table module after replacing its last production import.

- [ ] **Step 5: Re-run the targeted ruled-face tests**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-27-generic-surface-sampler-implementation.md#L108`)
Expected: PASS except for the separately recorded failures in the original suite.

### Task 4: Replace Complex And Direct B-Spline Templates

**Files:**
- Modify: `src/mesh/sampler/bspline/complex-patches/index.mjs`
- Modify: `src/mesh/sampler/bspline/direct-boundaries/index.mjs`
- Modify: `src/mesh/sampler/bspline/direct-patches/index.mjs`
- Modify: `src/mesh/sampler/bspline/grids/index.mjs`
- Modify: `src/mesh/sampler/bspline/trimmed-uv-grids.mjs`
- Remove the tables for direct and composite B-spline patches, including patches bounded entirely by B-splines.

- [ ] **Step 1: Write failing direct/complex B-spline guard tests**

Add checks that the B-spline samplers no longer contain:
- fixture-specific boundary/interior point tables
- precomputed triangle index tables
- comments or branches keyed to bundled model identifiers

- [ ] **Step 2: Run the direct/complex B-spline tests to verify failure**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-27-generic-surface-sampler-implementation.md#L130`)
Expected: FAIL on the current branch before the generic rewrite lands.

- [ ] **Step 3: Replace exact boundary/interior tables with generic retained-parameter selection**

Use knot lines and trim curvature to derive the sampling lattice. Apply constrained triangulation to its retained points and edges.

- [ ] **Step 4: Delete direct/complex template modules**

Remove the standalone template files after their callers are switched to the new helper path.

- [ ] **Step 5: Re-run the direct/complex parity tests**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-27-generic-surface-sampler-implementation.md#L143`)
Expected: PASS except for the failures already recorded at the start of this work.

### Task 5: Replace Spherical And Toroidal Template Paths

**Files:**
- Modify: `src/mesh/sampler/sphere/patches/index.mjs`
- Modify: `src/mesh/sampler/sphere/corner-boundaries.mjs`
- Modify: `src/mesh/sampler/torus/trimmed-faces/index.mjs`
- Remove the tables for spherical patches and toroidal corners.

- [ ] **Step 1: Write failing seam/pole generic tests**

Add or tighten tests around seam-aware and pole-aware face meshing without fixture-shaped data sources.

- [ ] **Step 2: Run the analytic parity block to verify failure**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-27-generic-surface-sampler-implementation.md#L160`)
Expected: FAIL before the spherical and toroidal generic rules are in place.

- [ ] **Step 3: Rewrite spherical and toroidal sampling around generic retained-parameter logic**

Implement generic seam/pole neighborhood handling and deterministic triangulation selection.

- [ ] **Step 4: Delete the spherical/toroidal template modules**

Remove the obsolete template files when imports are gone.

- [ ] **Step 5: Re-run the analytic parity block**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-27-generic-surface-sampler-implementation.md#L173`)
Expected: PASS except for separately accepted baseline-red cases.

### Task 6: Full Verification And Cleanup

**Files:**
- Modify: `docs/plans/2026-03-27-generic-surface-sampler-implementation.md`

- [ ] **Step 1: Run the guard test**

Run: `node --test test/src/mesh/surface-sampler-generic-guard.test.mjs`
Expected: PASS with no production template modules or fixture-specific meshing data left in `src/mesh/surface-sampler/`.

- [ ] **Step 2: Run the full `src` suite**

Run: `npm run test:src`
Expected: no new regressions beyond the accepted 11-test baseline unless those baseline failures are fixed during the reorganization.

- [ ] **Step 3: Update the plan checklist with outcomes**

Record which baseline failures remain and which modules were removed or rewritten.

- [ ] **Step 4: Prepare branch handoff**

Summarize:
- deleted template modules
- generic helper modules added
- targeted verification run
- remaining known-red baseline failures, if any
