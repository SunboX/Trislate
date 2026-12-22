# STEPtools AP203 Reference Parity Design

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

**Goal:** Make the plain JavaScript importer match the valid WebAssembly results shown by the `steptools-ap203` compare gallery, including import parameters, face boundaries, triangulation, serialized geometry, and rendering.

## Scope

The original acceptance run used the archived AP203 gallery (`79b3499ecd01:test/testfiles/steptools-ap203`).

The valid-oracle scope contains every gallery model whose WASM result is not marked as a known bad reference. The gallery currently marks `filler`, `piston`, `socks`, `st203-bapl`, and `tork` as known bad WASM references and explicitly warns not to tune `src` toward those outputs. Those models remain regression checks against their staged external references, but their known-wrong WASM meshes are not parity targets.

The current complete browser baseline loads 108 of 108 cards and reports 34 matching valid-oracle models, 15 mixed valid-oracle models, and 5 reference-issue models. The implementation is complete only when every valid-oracle model reports an exact face-parity match and visual inspection shows no left/right rendering difference, while every reference-issue model matches its seven staged Autodesk Viewer views (`front`, `right`, `left`, `back`, `top`, `bottom`, and `slightly_tilted`).

## Constraints

- Check the source geometry and trace the first difference between the two readers before changing production behavior.
- Production logic must derive from topology, surface and pcurve structure, the order of geometric operations, or source-backed numeric thresholds.
- Production code must not contain fixture names, model identifiers, STEP entity identifiers, captured coordinate tables, triangle templates, or fixture-specific parameter chains.
- Existing special-case-looking code encountered in the changed path must be replaced with a structural reference rule when the reference trace shows that it is not general.
- Reference and JavaScript instrumentation must be opt-in, filtered, and absent from normal import output and performance paths.
- Existing valid matches and staged-reference behavior must not regress.

## Approach

Work proceeds by mismatch family rather than by model:

1. Capture a fresh complete-gallery inventory and map each mismatched serialized face back to its STEP entity, surface type, boundary topology, and output-face position.
2. Cluster mismatches by their earliest shared structural divergence, such as edge tessellation, pcurve parameter transfer, frontier welding, range splitting, Delaunay insertion/replay, deflection refinement, orientation, placement, or serialization.
3. Select the highest-impact family and compare reference and JS state at the last matching phase and first differing phase.
4. Extend the existing `ReadStepFileWithTrace` path only when the required reference state is not already exposed. New trace fields stay generic and filterable by face or edge identity.
5. Add a focused regression that expresses the reference-derived structural rule and verify that it fails for the expected reason.
6. Implement the smallest shared JavaScript correction that replays reference ordering and arithmetic.
7. Verify the focused test, the affected mismatch family, all previously matching parity suites, and the complete browser gallery before moving to the next family.

This loop continues until no valid-oracle gallery mismatch remains.

## Components And Data Flow

### Gallery inventory

The compare page remains the model-level acceptance harness. Its existing compact face summaries identify geometry, boundary, span, and unpaired-face differences. Diagnostic inventory code may enrich those summaries with output-face and STEP-entity mappings, but must not change comparison tolerances to hide differences.

### Reference trace

The existing reference trace collector and `ReadStepFileWithTrace` export provide meshing settings, retained edge parameters, pcurve samples, face ranges, frontier nodes, replay steps, control-node decisions, and output triangulations. Missing evidence is added at the reference operation that owns it, then serialized through the same debug-only trace contract.

### JavaScript trace comparison

JavaScript diagnostics expose the corresponding intermediate state only under explicit debug options. A comparison helper finds the first unequal phase and reports exact values and indexes. The helper belongs in tests or tools unless it is also needed by normal library consumers.

### Shared production correction

The correction belongs at the earliest divergent shared algorithm. Later mesh output must follow naturally from the corrected state; post-processing that reshapes a result to resemble a known fixture is forbidden.

## Failure Handling

- A browser worker failure is treated separately from a parity mismatch and is traced from the thrown error or last progress phase.
- A timed-out diagnostic is not treated as evidence of incorrect geometry; it is rerun with an appropriate timeout or isolated at face level.
- If reference tracing cannot resolve topology identity by geometry alone, the trace must expose stable transfer/topology identity rather than selecting a coincident edge heuristically.
- If a proposed fix improves one fixture but regresses an existing valid match, the shared rule is considered incomplete and must be traced further instead of allowlisted.

## Testing

Every behavior change follows test-driven development:

- Add a focused unit or compatibility test that fails against the current JS behavior while deriving expected state from reference output or a source-faithful synthetic case.
- Run the focused test and record the expected failure before editing production code.
- Implement the general rule and rerun the focused test.
- Run the related `test/src/compat/steptools-ap203-*.test.mjs` and reference meshing trace parity suites.
- Run `npm run test:src` after each completed mismatch family.
- Run `npm test` when reference/WASM, compatibility, or compare surfaces change.
- Reload the full compare gallery, require 108 of 108 ready cards with no page or console errors, and inventory every non-match.
- Capture final browser screenshots for representative repaired families and the complete-gallery status.

## Acceptance Criteria

- All valid-oracle gallery models report zero face-level geometry, boundary, span, and unpaired-face mismatches.
- Left and right rendering, camera framing, mesh counts, triangle counts, vertex counts, colors, hierarchy, units, bounds, face order, and per-face serialized arrays match wherever the reference mesh represents the source geometry correctly.
- The five known-bad WASM reference models are excluded from WASM-parity acceptance and their SRC renderings match all seven staged Autodesk Viewer views.
- No production code or comment names or encodes an AP203 fixture, model, entity id, captured mesh, or expected-output template.
- Relevant focused suites, `npm run test:src`, `npm test` when applicable, browser console checks, and the fresh full-gallery run pass.
