# Reference Meshing Trace Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

Use the [trace design](2026-03-28-reference-meshing-trace-design.md) to compare each edge-sampling decision with its JavaScript counterpart. The library tests consume the diagnostic build through [the build resolver](../../tools/lib/reference-build.mjs).

Add a separate diagnostic export that runs the ordinary import pipeline. Collect only the requested edges and faces and serialize the result when the caller requests a trace. Keep the existing import functions unchanged.

---

### Task 1: Document The Trace Contract

**Files:**
- Create: `docs/plans/2026-03-28-reference-meshing-trace-design.md`
- Create: `docs/plans/2026-03-28-reference-meshing-trace.md`

- [ ] **Step 1: Write the scoped design note**

Record:
- the new debug export name
- the trace payload shape
- the hook points
- the no-default-overhead constraint

- [ ] **Step 2: Write the implementation plan**

List the trace inputs, required exports and diagnostic checks.

### Task 2: Add A Failing Baseline Trace Test

- [ ] **Step 1: Write a failing test for the new debug export**

The compatibility test checks the following behavior.
- loads the matching diagnostic JavaScript and WebAssembly pair
- asserts `ReadStepFileWithTrace` exists
- requests a filtered trace for one known `0805` edge
- expects `result.success === true`
- expects `result.trace.edges` to contain the selected edge metadata and a non-empty `finalParameters` array

- [ ] **Step 2: Run the baseline test to verify it fails**

Run the trace contract check.
Expected: FAIL because the new export does not exist yet.

### Task 3: Implement The Trace Collector And Binding

Define a collector for the filtered trace events. Extend the importer declaration and initialization, import utilities, geometry traversal and JavaScript bindings to pass the requested filters and return the collected events.

- [ ] **Step 1: Add trace options to import params**

Add opt-in debug fields for:
- `enableMeshingTrace`
- optional `traceFaceIds`
- optional `traceEdgeIds`

- [ ] **Step 2: Add collector data structures**

Implement generic trace structs for:
- edge metadata
- walk steps
- split steps
- final retained parameter and point chains

- [ ] **Step 3: Expose the trace through the JavaScript interface**

Add `ReadStepFileWithTrace(buffer, params, traceOptions)` to the WebAssembly bindings and serialize the trace payload into the result object.

- [ ] **Step 4: Re-run the baseline trace test**

Run the trace contract check.
The export should now exist. The payload check still fails until the sampler records its decisions.

### Task 4: Instrument Reference Meshing Hook Points

Instrument curve tessellation, edge discretization and tangential deflection sampling. Connect these events to the bridge’s geometry traversal and trace collector.

- [ ] **Step 1: Capture retained curve-walk decisions**

Instrument the tangential-deflection path to record:
- current, candidate, and midpoint parameters
- angular and deflection coefficients
- accept/reject outcome

- [ ] **Step 2: Capture same-parameter 2D split decisions**

Instrument the curve-tessellator split path to record:
- segment bounds
- inserted parameters
- sampled pcurve UVs when available

- [ ] **Step 3: Capture final retained chains per traced edge**

After meshing, store:
- final retained parameters
- final retained 3D points
- face/edge metadata

- [ ] **Step 4: Re-run the baseline trace test**

Run the trace contract check.
Expected: PASS for the new export shape and filtered trace payload.

### Task 5: Load the diagnostic build and trace 0805

**Files:**
- Modify: `test/src/mesh/surface-sampler-basic-fixtures.test.mjs`
- Optionally create: `test/src/compat/pcb-components-reference-trace.test.mjs`

- [ ] **Step 1: Locate the matching loader and binary**

Resolve the loader with `REFERENCE_DIAGNOSTIC_MODULE`. The default path is under `reference-builds/build/wasm/Release/`. Use `CAD_REFERENCE_ROOT` to change the reference root or `CAD_REFERENCE_MODULE` to select a loader directly. Keep the matching binary beside the loader.

- [ ] **Step 2: Add a JS-side regression that consumes the reference trace**

Add a focused test that requests the reference trace for selected `0805` edges and asserts the accepted `finalParameters` chain for at least one still-failing family.

- [ ] **Step 3: Run the focused trace regression**

Run: `node --test test/src/mesh/surface-sampler-basic-fixtures.test.mjs`
Expected: PASS for the trace export, with the `src` parity test still red until the next sampler fix.

### Task 6: Compare retained samples for 0805

**Files:**
- Modify: `src/mesh/sampler/bspline/rails/index.mjs`
- Modify: `src/mesh/sampler/bspline/projected-pcurves/index.mjs`
- Modify: `test/src/mesh/surface-sampler-basic-fixtures.test.mjs`

- [ ] **Step 1: Compare reference trace steps against JS retained-parameter walk**

Compare both sequences to identify the first divergent decision for each remaining `0805` edge family.

- [ ] **Step 2: Add a failing focused regression for that exact branch**

Keep the regression generic in production code and fixture-specific only in tests.

- [ ] **Step 3: Implement the minimal shared `src` fix**

Patch the retained-parameter walk or face-local evaluator only after the traced divergence is confirmed.

- [ ] **Step 4: Run focused 0805 verification**

- Check that the diagnostic export still returns a filtered trace.
- `node --test test/src/mesh/surface-sampler-basic-fixtures.test.mjs`
Historical regression command (`79b3499ecd01:docs/plans/2026-03-28-reference-meshing-trace.md#L148`)

Expected: the trace export stays green and the number of `0805` mismatches falls.
