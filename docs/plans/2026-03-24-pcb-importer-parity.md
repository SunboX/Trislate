# PCB Importer Parity Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

**Goal:** Make `src` match the comparison importer for the bundled PCB STEP fixtures, including mesh grouping, colors, and geometry counts.

**Architecture:** Use the WebAssembly reference build in compatibility tests. Check mesh grouping first, then color scope and face traversal. Compare tessellation after the groups and face order agree. Keep the compare page unchanged except for verification, and fix importer internals rather than massaging example output.

**Tech Stack:** Plain JavaScript ESM, Node test runner, the WebAssembly reference build, `src` semantic and meshing pipeline, Chrome compare-page verification

---

### Task 1: Lock Mesh Partitioning Parity

**Files:**
- Modify: `test/src/compat/pcb-components-regressions.test.mjs`
- Modify: `src/brep/topology/index.mjs`
- Modify: `src/mesh/mesh-builder.mjs`

**Step 1: Write the failing test**

Add a regression that compares `src` and baseline mesh counts for representative multi-body fixtures such as:

- `CON-6.35-YKB21-5012SN.step`
- `CON-6.35-YKB21-5074.step`
- `PDFN5x6.step`
- `TJ-306.step`

Assert the exact baseline mesh counts and keep the fixture names out of production code.

**Step 2: Run test to verify it fails**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-24-pcb-importer-parity.md#L31`)
Expected: FAIL because `src` still collapses multiple reference mesh buckets into one mesh per semantic node.

**Step 3: Write minimal implementation**

Allow one semantic node to emit separate meshes for solids, independent shells and the group of standalone faces.

**Step 4: Run test to verify it passes**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-24-pcb-importer-parity.md#L40`)
Expected: PASS for the new mesh-count assertions.

### Task 2: Lock Mesh And Face Color Scope Parity

**Files:**
- Modify: `test/src/compat/pcb-components-regressions.test.mjs`
- Modify: `src/assembly/semantic-builder/`
- Modify: `src/brep/topology/index.mjs`
- Modify: `src/mesh/mesh-builder.mjs`

**Step 1: Write the failing tests**

Add targeted regressions for fixtures where color scope differs from baseline, including cases with unexpected face colors or collapsed color buckets such as:

- `WR-FPC0.5-24Z.step`
- `SMD-1004S.step`
- `C3.0A.step`
- `C3.5A.step`

Assert exact parity for color count, colored-face count, and representative mesh or face color presence.

**Step 2: Run test to verify it fails**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-24-pcb-importer-parity.md#L64`)
Expected: FAIL when a style applies to more faces than its representation or label permits.

**Step 3: Write minimal implementation**

Tighten representation-scope style resolution and face-color precedence so mesh-level colors and face-level overrides match the baseline assembly behavior.

**Step 4: Run test to verify it passes**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-24-pcb-importer-parity.md#L73`)
Expected: PASS for the new color assertions.

### Task 3: Lock Face Extraction And Ordering Parity

**Files:**
- Modify: `test/src/compat/pcb-components-regressions.test.mjs`
- Modify: `src/brep/topology/index.mjs`
- Modify: `src/mesh/mesh-builder.mjs`

**Step 1: Write the failing tests**

Add focused regressions for fixtures where dropped faces or face ordering still differs from baseline. Use exact count assertions and representative face-alignment checks for cases like:

- `0603.step`
- `0805.step`
- `C2.5A.step`

**Step 2: Run test to verify it fails**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-24-pcb-importer-parity.md#L93`)
Expected: FAIL because `src` still drops or reorders some supported faces relative to baseline output.

**Step 3: Write minimal implementation**

Adjust face collection and serialization so supported faces are emitted in a stable order that better mirrors the reference traversal contract.

**Step 4: Run test to verify it passes**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-24-pcb-importer-parity.md#L102`)
Expected: PASS for the new face-parity assertions.

### Task 4: Close Tessellation Count Gaps Fixture By Fixture

**Files:**
- Modify: `test/src/compat/pcb-components-regressions.test.mjs`
- Modify: `src/mesh/sampler/index.mjs`
- Modify: `src/mesh/mesh-builder.mjs`

**Step 1: Write the failing tests**

Add exact baseline count assertions for representative curved fixtures from both sides of the mismatch spectrum, including:

- over-tessellated cases such as `A14AB4P.step`, `LQFP64.step`, and `C0805.step`
- under-tessellated cases such as `SOT-23.step`, `SOP-8.step`, and `XH2.54-03Z.step`

**Step 2: Run test to verify it fails**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-24-pcb-importer-parity.md#L121`)
Expected: FAIL when curved faces produce different triangle counts in the two readers.

**Step 3: Write minimal implementation**

Locate the first differing edge sample, trim or triangulation decision. Correct the underlying geometry rule and verify its effect on vertex positions, normals, connectivity and counts across the PCB corpus.

**Step 4: Run test to verify it passes**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-24-pcb-importer-parity.md#L130`)
Expected: PASS for the targeted tessellation fixtures.

### Task 5: Prove Bundled PCB Fixture Parity

**Files:**
- Modify: `test/src/compat/pcb-components-regressions.test.mjs`

**Step 1: Add a bundled parity sweep**

Add or extend a helper-driven test that compares `src` against the comparison importer for all bundled PCB fixtures on:

- mesh count
- triangle count
- vertex count
- colored face count
- unique color count
- hierarchy node count where stable

**Step 2: Run the focused parity suite**

Historical regression command (`79b3499ecd01:docs/plans/2026-03-24-pcb-importer-parity.md#L153`)
Expected: PASS

**Step 3: Run the full relevant suite**

Run: `npm run test:src`
Expected: PASS

**Step 4: Run browser verification**

Compare the same PCB models with matching camera settings and import parameters.
Expected:
- left and right cards render matching geometry for the bundled fixtures
- compare summaries report matching metrics
- Chrome screenshot checks no longer show obvious left/right geometry drift on representative models

**Step 5: Commit**

```bash
git add docs/plans/2026-03-24-pcb-importer-parity-design.md docs/plans/2026-03-24-pcb-importer-parity.md test/src/compat/pcb-components-regressions.test.mjs src/brep/topology/index.mjs src/mesh/mesh-builder.mjs src/mesh/sampler/index.mjs src/assembly/semantic-builder/
git commit -m "fix: align src pcb importer with baseline parity"
```
