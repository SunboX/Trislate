# Reference parity for 113 retired gallery models

Final verification completed on 2026-10-23 after resuming from the requested pause. Changes remain in the current checkout. The remaining default S9, M7 and M9 differences are fixed. No additional runtime changes were needed during final verification. No commit, push, publication or release was performed by this task. The package and lockfile development version are 0.0.39.

## Acceptance and current evidence

The unchanged strict comparator checks public metadata, hierarchy, retained and unused nodes, positions, normals, exact Float32 rendering attributes and ordered oriented triangle corners against `dist/comparison-loader.js`. Geometry comparisons retain the existing 1e-9 position and 1e-6 normal tolerances; strict rendering additionally requires exact Float32 values and triangle order. Do not replace this with counts or visual similarity alone.

- Complete strict default gallery audit: **113/113** (group B 74/74, group S 30/30, group M 9/9).
- Repeated on 2026-10-23 after the final retained endpoint-tolerance change: **113/113** again. Full strict JSON reports were saved locally with the October 23 audit.
- S9, M7 and M9 each pass complete strict comparisons for nine parameter sets: default; angular deflection 0.37; absolute deflection 0.03 with angle 0.6; inch; foot; centimeter; meter; bounding-box ratio 0.002 with angle 0.25; absolute deflection 0.1 with angle 1. S5 and M8 also retain complete strict default rendering.
- Regression coverage includes reference comparisons for rotated/translated shared spline wires, apex orientation variants, periodic elliptical trims across units, closed projected trims, shared shell traversal/tolerances, and synthetic open spline reversals across degrees and translations.
- Final browser reloads: all 226 cards ready across the three original URLs; all 113 models report zero face-level mismatches. S9, M7 and M9 were inspected side by side. Screenshots and complete strict audit JSON were saved locally with the October 22 audit.
- All three browser galleries were reloaded again on 2026-10-23: 226/226 cards ready, 113/113 model comparisons without face-level mismatches. Fresh S9, M7 and M9 side-by-side screenshots were visually inspected.
- Completed `CAD_TEST_CONCURRENCY=6 npm test` on 2026-10-23: **3,399 tests, 3,383 passed, zero failed or cancelled, 11 skipped and 5 TODO**, exit code 0, duration 1,400.7 seconds. This consolidated run includes every src test and the baseline suites. The local October 23 audit included `npm-test.log`.
- The earlier interrupted consolidated run is superseded by this completed run. The earlier separate `npm run test:src` had three infrastructure failures from reading a diagnostic WASM file while a build replaced it. Those shell traversal tests pass in the completed consolidated run; the build was kept unchanged throughout verification.

These statements cover the recorded inputs and parameter sweep, not every possible CAD model or parameter combination.

## Geometry and meshing changes

### Projection and supporting geometry

- Planar collapsed conic projection uses the degree-eight fit and its quadrature data, rather than an input-specific approximation. Synthetic reference tests vary radius and interval.
- Pcurve construction endpoint caching follows evaluated 3D curve endpoints, working precision, transfer order and the two-entry cache chronology. Natural constant-U isoline projection retains curve analysis's cached point and distance, and reverses exact parameter correspondence through the basis interval sum.
- Revolution evaluation retains the arithmetic for positions and second derivatives and its singular derivative threshold. Control-surface evaluation is separated by responsibility rather than containing model templates.
- 3D edge parameter adjustment reverses the actual supporting open B-spline when projected endpoint parameters decrease. Reversing the range alone gives a different 3D curve and pcurve. Reference-backed synthetic tests cover several degrees, translations and nonuniform knot spacing. Knot reversal uses B-spline curve evaluation’s incremental unique-knot arithmetic and reverses multiplicities before rebuilding the full vector.
- Projection endpoint correction repairs a near-singular endpoint using the transferred vertex tolerance and successive projected chords. Its unbounded line intersection retains the point on the second line, as in conic intersection; averaging or replacing the fixed coordinate changes downstream triangle order.
- Surface evaluation in pcurve deflection refinement extrapolates retained UVs rather than clamping to a B-spline's natural domain.

### Topology, units and tolerances

- Supporting line intervals are retained in transfer units, oriented for the edge occurrence, and shared consistently by projection contexts and support bounds. A source-unit divide/multiply round trip changes reference endpoint bits.
- Revolution working bounds use retained pcurve bounds, clipping to the natural domain and the reference surface grid, without control-pole containment shortcuts.
- Same-parameter validation measures the actual retained revolution pcurve against the 3D curve, then propagates the resulting shared edge/vertex tolerance. Closest-point surface distance measures another representation and is not a substitute.
- Adjacent wire intersection checks convert vertex tolerance through the support's U/V resolutions. The planar twice-tolerance rule cannot be applied unchanged to curved supports.
- Shell assembly replacement children are traversed in the containing edge's orientation before cutting-line junctions are paired.
- Periodic seam endpoints retain the original physical vertex identity when wire splitting reuses an endpoint. Shell wire collection joins topology before mesh UV allocation. Wire ordering and mesh repair use transferred UV units, including cone slant V.
- Physical periodic edge allocation, stored pcurve coefficient translations, edge range copy chronology, cut propagation and seam curve construction in 3D follow the reference operation order. They do not select behavior using model names or topology fingerprints.
- The obsolete topology-specific conical apex sector fallback was removed; the general reference conical frontier handles those inputs.
- Lazy owner pcurve preparation does not recursively request a physical mesh polygon while collecting shared cuts.

## Algorithms reviewed

The investigation covered the following operations.

- Edge geometry converter
- Curve projection onto a surface
- Surface analysis
- Wire analysis
- Wire repair
- Shell assembly
- Curve tessellator
- Mesh deflection
- Conic intersection calculation
- Tangential deflection sampling

Diagnostic extensions expose revolution B-spline basis geometry and wire composition before/after periodic wire shift correction. They add observations, not reference algorithm changes. The distribution build remains unchanged.

## Final verification status

All items from the pause checklist are complete:

1. The current checkout and branch were preserved; no branch, worktree, reference rebuild or subagent was created during final verification.
2. The consolidated test suite completed successfully against the completed diagnostic WASM build. It covers all src tests, including the previously affected shell suite.
3. All three strict default gallery audits were repeated after the final endpoint-tolerance change: 113/113 passed.
4. The permanent target regression suite passed all 27 S9/M7/M9 parameter comparisons, plus S5 and M8 defaults, within the completed consolidated run.
5. All three original browser galleries were reloaded and inspected: 226 ready cards, 113 model comparisons without face-level mismatches. S9, M7 and M9 also match in the visually inspected side-by-side views.
6. `git diff --check` is clean. Repository line-count and production template guards pass in the consolidated suite. No task-owned test process remains running.

The final audit reports, test log and machine-readable summary were saved locally with the October 23 audit. No further runtime edits were necessary during this verification pass. All verification reported here retains the existing comparator and tolerance settings.

Latest focused results: `retained-endpoint-tolerance-final-regressions.log` 6/6; `reference-knot-reversal-regressions.log` 3/3; `final-closed-pcurve-guards.log` 2/2; `final-reference-healing-guards.log` 7/7. These logs are under a temporary directory for the audit.

No known S9/M7/M9 differences remain in the nine tested parameter sets. Do not introduce model-specific fixes, relax comparisons, or treat these finite checks as proof for every possible model.

Temporary reference traces, experimental scripts and full audit JSON are in a temporary directory for the audit. The production implementation and regression tests are in the repository; no temporary model-specific diagnostic data is required at runtime.
