# STEP importer performance and mesh parity, November 26

The comparison covers all 233 models in the original eight groups. The starting reader was version 0.0.66 at `1cf0842111`. The reference was the release WASM binary, SHA-256 `e43c3ceb749c2e848d76f0b69cf23d43816ae56c73e1c645cf747fac6d70d6bf`. Each reader received identical model bytes, output units and deflections.

## Geometry and viewport checks

The final shared JavaScript module has SHA-256 `9a8099cfd931a57cc9da04f9074c4b770e8fe92f29e97f3784ce0ce5b4c3b40e`. At default settings all 233 results preserved the starting JS reader’s hierarchy, own-key order, face ranges, node order, triangle indices, colors, positions, normals and signed zeros.

| Settings | Comparisons | Exact complete matches to WASM |
| --- | ---: | ---: |
| Gallery defaults, millimeters | 233 | 228 |
| Millimeters, absolute deflection 15, angular deflection 3 | 233 | 228 |
| Inches, bounding-box ratio 0.001, angular deflection 0.65 | 233 | 229 |
| Centimeters, meters and feet, 17 selected models, two deflection modes per unit | 102 | 96 |
| **Total** | **801** | **781** |

Each of the 20 differing results belongs to one of the five documented STEP Tools inputs. The 102 additional combinations used angular deflection 0.5, with either bounding-box ratio 0.001 or absolute deflection equivalent to 0.1 mm. All 96 cases drawn from the ordinary reference models matched. The six remaining cases were the selected piston example.

Chrome opened all eight original URLs. All 466 cards rendered. Every SRC default camera, transparent render and displayed viewport matched the starting JS build. SRC and WASM had identical default pixels on 229 of 233 models. Socks has a matching default view despite its differing extrusion depth. The updated JS also preserved all 37 calibrated views of the five source-correct differences. The browser recorded zero page errors and zero failed network requests.

## Timing method

Chrome 158.0.8127.38 ran the starting JS reader, updated JS reader and shipping WASM with independent gallery workers. Each model received one untimed warm-up and three timed imports per engine. The readers rotated through all three execution positions for each model. Model caching was disabled. The worker interval measures the import after engine initialization. The gallery totals sum each model’s median.

Fresh-navigation timing uses the original gallery scheduler and a new browser context for each page. Both engines load together. For each engine the measurement ends two animation frames after its last card reports ready. This includes fetching, queueing, worker startup, viewer setup and an opportunity for Chrome to draw the visible viewport. Baseline and updated page order alternated by gallery and round.

## Warm worker results

The 233 per-model medians sum to 51.853 s for the starting JS reader, 45.650 s for the updated reader and 32.590 s for WASM. The updated reader saved 6.203 s (12.0%) and finished sooner on all 233 in this run. On the 228 models with agreeing complete results, JS took 39.515 s and WASM took 29.796 s. [Three timed reads per model and engine](evidence/README.md#2026-11-26-gallery-import-timings-csv)

| Gallery | Models | Previous JS (s) | Updated JS (s) | WASM (s) | Updated JS at WASM speed or faster |
| --- | ---: | ---: | ---: | ---: | ---: |
| PCB components | 34 | 8.260 | 7.183 | 5.872 | 13 |
| STEP Tools AP203 | 54 | 25.417 | 22.333 | 14.329 | 12 |
| Retired group B | 74 | 1.760 | 1.596 | 1.121 | 12 |
| Retired group S | 30 | 1.507 | 1.334 | 0.922 | 0 |
| Retired group M | 9 | 1.779 | 1.592 | 0.839 | 0 |
| NIST AP203 geometry only | 11 | 3.953 | 3.414 | 2.137 | 0 |
| NIST AP203 with PMI | 5 | 2.195 | 1.967 | 1.638 | 2 |
| NIST AP242 with PMI | 16 | 6.981 | 6.233 | 5.731 | 10 |
| **All eight galleries** | 233 | 51.853 | 45.650 | 32.590 | 49 |

The starting reader matched or beat WASM on 38 models and the updated reader did so on 49. A second run measured nine borderline models with two warm-ups and seven recorded rounds. Substituting those medians changes one result, bringing the updated count to 50. The table uses the uniform three-round protocol for every model.

## Fresh gallery loads

Across three alternating rounds (48 fresh navigations), the median of the eight-gallery sums for the last SRC card fell from 34.414 to 31.228 s, a 9.3% reduction. The WASM side of the updated pages took 38.151 s. All eight SRC galleries finished sooner than their earlier JS versions. SRC reached the last-card milestone at least as early as WASM in seven of eight galleries, up from six. The nine-model group took 1.442 s with SRC and 1.275 s with WASM.

The gallery's existing scheduler used two SRC workers and one WASM worker on this machine. The first listed SRC card reached its two-frame milestone in 3.696 s summed over the eight starting galleries and 3.762 s over the updated galleries. The measurements above give the median of each complete round. [All fresh-navigation measurements](evidence/README.md#2026-11-26-gallery-navigation-csv)

## Where the reader spent time

- The mesh repair discretization key encodes the working and document-space occurrence transforms for many incident edges. A private serial transfer now retains each completed transform's exact binary encoding. Foreign jobs, mutable matrices and diagnostic observers read the current coefficients. On M8, LQFP64 and rear, 31,402 recorded budget keys matched fresh encoding. Fourteen alternating replays reduced median time in this operation from 3.81 to 0.29 ms, 96.78 to 7.16 ms and 99.15 to 9.04 ms respectively.
- B-spline curve evaluation reuses the prepared polynomial span. The Extrema search stores the sampled lattice in contiguous arrays and preserves the traversal and tie order. The pcurve projector avoids repeating the endpoint search before testing a straight pcurve. A full isoparametric pcurve can use its established boundary coordinate directly.
- Independent surface adaptors retain their own knot-side selection and share the polynomial coefficients of a private, unchanged control net for the selected U/V span. On rear and ESP_12 this reduced polynomial constructions from 119,676 to 59,458 and from 17,476 to 1,624. All 730,989 captured point and derivative calls retained their exact values. A separate compiled geometry kernel comparison matched 51,576 sampled grid points.
- For a B-spline face, UV bounding box expansion consumes the healed 2D trim and its parameter interval. A private wire now constructs its 3D edge only if intersection handling reads it. On four representative inputs the combined median time for this stage fell from 679.5 to 588.6 ms. The 27 reference checks covered three supports, three working units and three transfer precisions.
- The Delaunay replay retains link IDs in the traversal order of the packed map. An empty interior insertion pass keeps the completed boundary triangles and the original coordinate pool, including unused nodes. Diagnostic triangle records are built when an observer requests them.
- Wire-area integration keeps the forward parameter evaluation and reversed accumulation order used by geometric analysis. Planar line tolerance measurement evaluates all 23 stations used by edge validation with scalar coordinates. Generated pcurve copies and working UVs retain their coordinate provenance while allocating fewer intermediate arrays and property descriptors.
- A toroidal circle's cut parameters are available at the edge splitting stage. A query for those parameters now finishes before final face dispatch. A query for a cut position still evaluates the healed pcurve on the correctly shifted wire. On M9 this reduced full toroidal face preparations from 312 to 127 and wire bounding calculations from 1,626 to 546, with 314 physical wire projections in both versions.
- Periodic seam intersection queries can repeat after a wire is copied. Retaining exact intersection parameters in the bounded pcurve cache reduced median warm import time on nasty_cheese from 1,359 to 1,188 ms in a seven-round Chrome comparison. A control-polygon rejection experiment reached 1,145 ms. Its rounding bound for ill-conditioned knots could not be established, so the reader uses exact-result reuse.

## Differences exposed by coarse deflection

At 15 mm absolute linear deflection and 3 radians angular deflection, a valid edge can retain just its two endpoints. Tracing the first differences in node registration, projection and triangle export identified the following corrections.

| Operation | Reference behavior reproduced in JS |
| --- | --- |
| Cylindrical inner wire and collapsed conical bounds | meshing registers a retraced inner edge as a fixed link. Its conical range splitter rejects a collapsed V interval before inserting mesh nodes. |
| Closed extrusion rail | A closed B-spline rail can have coincident XYZ endpoints with different UVs. Both endpoints define the trimmed seam. |
| Extrusion triangle orientation | The UV triangulator and face orientation already determine winding. Coarse 3D chords can point away from the analytic normal. |
| Circular edge shared by a cone and a plane | mesh repair requires the earlier owners of both rails when it reconstructs the periodic seam. Omitting a predecessor changed a split by one floating-point step and lost the shared vertex. |
| Cylindrical boundary projection | constant-U generator of the cylinder constructs its line from first-order cylinder evaluation, adding the axis origin after the radial components. Rounding at the seam can determine the Delaunay diagonal. |

A separate meter-output check used 0.0001 m absolute linear deflection and 0.5 radians on rear. Its boundary vertices already matched. The sphere sampler admitted a node 2.85 × 10⁻⁸ radians from the trim that the reference trim classifier rejected. The sampler now tests the oriented, discretized wire with the range splitter’s U/V tolerances. All 40 meshes then agreed, including the two interior nodes and four triangles affected by the previous classification.

Tests use the public reader and the shipping WASM as well as reference intermediate traces. The five established STEP Tools reference differences are documented separately, with source geometry and camera checks. [Oriented face references](2026-11-19-oriented-step-face-references.md) · [Extrusion length and construction wires](2026-11-19-step-extrusion-and-wire-reference.md) · [Closed spline trims](2026-11-19-step-wireframe-reference-views.md)

An additional outer-wire probe varied face orientation, vertex identity and endpoint separation on a cylindrical patch. Both controls with a shared topological vertex matched WASM. Nine cases with deliberately disconnected vertices produced different repaired endpoints or triangle order in JS and WASM. The starting and updated JS readers agreed on all 16 cases. Those cases are separate from the gallery models.

The final `npm run test:src` run passed 5,401 tests, with 11 skipped and three TODOs. The consolidated `npm test` run passed 5,429 tests, with 12 skipped and three TODOs. Both completed with zero failures and zero cancellations.

## Running a comparison on generated scenes

The command-line auditor compares the complete public result with the reference WASM using the same parameters for both imports.

```sh
node tools/audit-gallery-reference-parity.mjs --folder=step-scenes --exact-result \
    --parameters='{"linearUnit":"millimeter","linearDeflectionType":"absolute_value","linearDeflection":15,"angularDeflection":3}'
```
