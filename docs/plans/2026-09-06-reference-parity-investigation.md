# Reference parity investigation and implementation plan

**Goal:** Match the checked-in WASM importer on both complete comparison galleries, including geometry, normals, colors, hierarchy, units, bounds, and rendering.

**Oracle:** `dist/comparison-loader.js` and its checked-in WASM, using the same `null` parameters as both comparison workers. Reference geometry algorithm and filtered traces explain each correction. Diagnostic builds must first be compared with the checked-in oracle for the affected geometry.

**Constraints:** Work in the current checkout. Preserve unrelated changes. No model identifiers, geometric fingerprints, captured coordinates, parameter arrays, or triangle templates in production. Do not weaken comparison tolerances or tests. The current request includes every model in both folders; older plan exclusions do not establish acceptance for this work.

- [x] Capture the complete 34-model PCB and 54-model AP203 baseline, including strict geometry and metadata differences beyond the gallery's aggregate face summaries.
- [x] Audit reference/WASM provenance and prove trace comparability before relying on intermediate reference state.
- [x] Replace hardcoded spherical boundary coordinates with a source-backed boundary construction; verify original and transformed geometry against reference output.
- [x] Replace hardcoded planar B-spline parameters and slot loops with the reference sampling/projection rules; add structural regressions.
- [x] Replace hardcoded shoulder triangulation tables with generic reference triangulation; validate affected faces and neighboring surfaces.
- [ ] Trace remaining direct B-spline range/frontier/refinement divergences from the last matching stage and add focused failing regressions before each shared correction.
- [ ] Continue through every remaining mismatch family using the same reference-first loop.
- [ ] Run `npm run test:src`, relevant compatibility tests, and `npm test` for changes to compatibility/reference/example surfaces.
- [ ] Reload both complete browser galleries, inspect repaired rendering, retain screenshots and exact residual counts, and report only measured results.

## Initial evidence

- The checkout began clean at `337ca38`, package version `0.0.32`.
- Both requested URLs respond successfully and expose 34 and 54 models respectively.
- `SOT-23.step`, ordered face 5, currently has 220 vertices / 412 triangles in JavaScript versus 202 / 376 in checked-in WASM. Boundary summaries match; geometry and face spans differ.
- Production audit found literal spherical boundary coordinates, exact B-spline knot/pole fingerprints with captured parameters, and shoulder triangle tables. These are implementation defects even where a bundled model currently appears to match.
- The existing diagnostic WASM is not byte-identical to `dist`; normal-output geometry must be checked before interpreting a trace as evidence for the final oracle.

Implementation and validation evidence will be appended as each reference-derived correction is verified.

## Verified reference findings and corrections

### Live B-spline control batches

Deflection-controlled Delaunay refinement collects a batch of triangle-center and link-midpoint candidates, then calls the live mesher once. Triangle containment and retriangulation use geometric tests and link movability independently of the candidate’s origin.

The JS implementation instead ran a second simulated insertion pass before live insertion and additionally rejected some triangle-center hits on free edges. Both rules are absent from the comparison build. Live Watson replay now handles its own candidate batch, and the source-dependent free-edge rejection is removed.

For the initially divergent SOT-23 face, fresh full-shape reference traces and JS traces now have the same triangle graph at every refinement stage: 78/128, 141/254, 190/352, and 202/376 vertices/triangles. Final nearest-coordinate error is below `1e-15`, with zero mapped triangle differences and no remaining gallery face mismatch for this model in the focused audit. This is face-specific proof of the shared correction, not full-gallery completion.

The source-derived free-edge regression failed before correction and passes afterward. The existing reference lead-face span regression likewise failed before the live-batch correction and passes afterward; it now additionally checks a bijective coordinate mapping and the complete oriented triangle graph against the running checked-in WASM.

### Reference normal generation

The face serializer always computes vertex normals. Reference normals accumulate area-weighted triangle cross products with float precision, normalize using the reference float reciprocal operation, and promote to unit direction for output. Keeping analytic surface normals in JS disagrees with that rendering contract even when vertex positions match. The serializer correction follows those reference operations. Connectivity mismatches remain visible rather than being hidden by analytic smoothing.

### Baseline coverage

Both full browser pages completed: 68/68 PCB cards and 108/108 AP203 cards. The independent 88-model audit also checked GPU float32 positions and normals, oriented triangle multisets, hierarchy, colors, and displayed summaries. Its rolling source snapshots are retained under `/tmp/comparison-gallery-baseline-20260906/`; this run overlaps implementation and is therefore diagnostic rather than final acceptance. A final full run must use settled source.

### Stored triangle order and strict containment

Reference triangle construction stores the inserted-node link first, and node enumeration preserves that cyclic origin. JS replay export was rotating boundary-touching triangles to start on a boundary edge. That postprocessing is removed: it changes floating-point barycenter arithmetic and is absent from the reference controller. A synthetic insertion regression failed before correction and now verifies the reference stored order.

The live JS containment predicate also expanded every triangle by `64 * Number.EPSILON` and accepted either winding. The kernel requires all three stored signed distances to be nonnegative. Its squared tolerance controls frontier handling only. The implementation now follows that rule, with a failing-first regression for a point one representable step outside a free edge. The existing reversed-winding assertion was corrected against the reference source contract, rather than relaxing geometry tolerances.

For the SOP-8 face initially producing 54 vertices / 89 triangles, a diagnostic replay with reference boundary UVs now reproduces every reference UV bit-for-bit and every oriented triangle at all four control iterations: 39/59, 52/85, 55/91, 57/95. The subsequent projected-pcurve precision correction reproduces those reference boundary UVs through the real import path; all 171 SOP-8 faces now pass the focused gallery geometry audit.

### Analytic shell face order

Reference STEP shell transfer preserves the source shell face sequence. JS serializer code instead swapped inferred cylindrical and conical seam twins, placing correct geometry on the wrong public face. The unsupported reorder and its private matching helpers are removed. The complete ESP_12 audit now compares 2,303 faces with zero geometry, boundary, or span mismatches. Reference public-output regressions cover both analytic surface types.

### Integration verification capacity

The consolidated Node runner defaults to host-sized concurrency. Combined reference/WASM oracle tests exhausted host resources while development checks were also active, so the interrupted run is not final verification. `CAD_TEST_CONCURRENCY` now optionally limits test-file concurrency while retaining the repository-owned npm commands. Final checks should use `CAD_TEST_CONCURRENCY=2 npm run test:src` and `CAD_TEST_CONCURRENCY=2 npm test`; individual regressions still run through Node's test runner as before.

### Obsolete direct cap fallback removal

All sixteen five-edge direct caps and the direct side walls in the scoped comparison already enter the generic reference range/replay sampler, as confirmed by sampler traces. Removed the later cap graph templates and side-wall fallback, including their exact pole-count signatures, fixed 18-node boundary replacement, fixed 16-triangle tables, and shape-relative extra-control budget. The existing sixteen-cap reference span comparison passes after removal. This removes invalid behavior from fallback paths without replacing it with another fixture-specific rule.

### Reference frontier replay test identity

Four toroidal replay regressions combined JS boundary-loop indexes with a reference frontier node pool. The reference mesher allocates nodes in topological edge order, which can differ from classifier traversal order. The tests now map the recorded reference classifier vertices exactly to the recorded frontier pool and use the recorded range-splitter metric. No coordinate tolerance was enlarged and the existing reference geometry assertions remain. With consistent inputs, both full 57-vertex / 90-triangle graphs reproduce reference exactly, rather than only the previously asserted local regions.

### Structured caps without fitted mesh budgets

Removed the structured cap formula `boundaryCount * (5.178 + depthRatio * 2.97)`, the seam-position count offset, the metric-selected falling-row diagonals, and the fallback that filled a requested interior quota. The cap now uses the constrained reference frontier, NURBS range nodes, and live deflection control without a target count.

The boundary discrepancy was isolated by replaying the recorded reference UVs: the entire reference precontrol mesh and all three control iterations matched exactly in UV and oriented connectivity. Reference isoparametric curve test projects circular trims lying on a surface boundary onto the extracted one-dimensional iso curve. Reproducing that continuation and using curve-level reference circle discretization resolves both the tiny UV error and the nondefault segment-count error. Public regressions compare both caps of both C3 fixtures against checked-in WASM at default, coarse, and fine parameters (12 complete face graphs), including a bijective position map within `1e-9` and oriented triangle connectivity.

### Reference packed integer domain traversal

The old replay reconstructed domain ordering from the maximum live element ID and used one-based 32-element block boundaries. The packed integer set groups IDs using `id >> 5`, grows according to occupied packed nodes, and preserves bucket-chain changes across deletions, reinsertion, and rehashing. A generic packed map now retains that history for triangle and link domains, including replay branch clones. The free-edge search also builds its temporary map by visiting links in domain order and keeping those with at most one incident triangle.

The diagnostic bridge executes arbitrary add/remove/resize/clear operations in the actual geometry kernel map. Three regressions reproduce sparse keys, block boundaries, bucket growth, deletion/reinsertion, clearing, and cloning; final key order and every recorded bucket count agree with the compiled reference oracle. The focused shared-replay, C3, and PDFN batch passes 25 tests, and four SOT/SOP public regressions remain green.

### Consolidated intermediate run

The first bounded-concurrency source-suite run completed but is not acceptance: it overlapped a briefly inconsistent export removal, causing import failures in later test files. Those imports are restored. Other independent failures were retained for investigation, including older scoped reference assertions, projection cache contracts, template API checks, and the repository-wide file-size limit. A clean run after all writers settle remains required.
