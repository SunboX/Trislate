# STEP import performance in 0.0.70

SRC had a lower median time to display the final model than shipping WASM on all eight galleries. Across seven fresh-navigation rounds, the median eight-gallery sum was 30.222 s on 0.0.70, 31.042 s on 0.0.69 and 37.607 s for WASM on the 0.0.70 pages. Warm importer time across all 233 models fell 3.78%, from 44.616 to 42.928 s. WASM completed the same warm reads in 32.758 s. The previous version is commit `eb5f0bda`. [0.0.69 measurements](2026-11-27-step-import-0.0.69.md)

## Warm imports in Chrome

Chrome 158.0.8127.38 loaded identical STEP bytes and mesh parameters using separate workers for each engine. After one untimed read per engine, each model had three timed reads that bypassed the result cache and rotated engine order. Each gallery total sums the individual model medians. The timer covers the importer.

| Gallery | Models | 0.0.69 (s) | 0.0.70 (s) | WASM (s) |
| --- | ---: | ---: | ---: | ---: |
| PCB components | 34 | 7.157 | 6.810 | 5.959 |
| STEP Tools AP203 | 54 | 21.592 | 20.876 | 14.353 |
| Retired group B | 74 | 1.604 | 1.565 | 1.121 |
| Retired group S | 30 | 1.333 | 1.298 | 0.923 |
| Retired group M | 9 | 1.463 | 1.286 | 0.832 |
| NIST AP203 geometry only | 11 | 3.347 | 3.229 | 2.158 |
| NIST AP203 with PMI | 5 | 1.926 | 1.919 | 1.649 |
| NIST AP242 with PMI | 16 | 6.195 | 5.946 | 5.763 |
| **Total** | **233** | **44.616** | **42.928** | **32.758** |

The 0.0.70 reader was faster on 168 models, tied on 4 and slower on 61. The largest reduction was on `jack_in_the_box.stp` (2,259.2 → 2,026.5 ms). The largest increase was on `socks.stp` (1,130.6 → 1,193.9 ms).
Across the full gallery, SRC took 1.31 times the summed WASM import time. It matched or beat WASM on 53 models, up from 51.

For the 228 models with matching complete default output, 0.0.69, 0.0.70 and WASM summed to 38.842, 37.283 and 29.945 s. Across all 233 models, worker round trips including fetch, packing and messaging summed to 45.332, 43.629 and 33.573 s respectively. [All per-model trials](evidence/README.md#2026-11-27-070-gallery-worker-timings-csv)

### Models with slower first results

Two models had initial medians more than both 10 ms and 5% slower than 0.0.69. Each was repeated in eight independent worker sets with four warm-ups and seven measured reads per worker. The NIST workers also included shipping WASM. For `socks.stp`, the repeated digest comparison used the two JS releases because the reference geometry differs.

| Model | Initial 0.0.69 → 0.0.70 (ms) | Repeat 0.0.69 → 0.0.70 (ms) | Median paired change (ms) | Faster on 0.0.70 | Worker-set medians faster |
| --- | ---: | ---: | ---: | ---: | ---: |
| `socks.stp` | 1,130.6 → 1,193.9 | 1,199.0 → 1,167.9 | −11.95 | 36/56 | 7/8 |
| `nist_stc_06_asme1_ap242-e3.stp` | 191.0 → 203.2 | 200.5 → 204.9 | +4.75 | 25/56 | 1/8 |

The `socks.stp` increase reversed on repeat. The NIST STC 06 increase persisted in the primary seven-read measurement. The pre-specified final three reads per worker had a paired median of −5.75 ms (16 of 24 faster). The NIST WASM median was 209.0 ms and all three NIST result digests matched. [All follow-up reads](evidence/2026-11-27-070-model-worker-repeats.csv)

## Fresh gallery loads

Each URL opened in its own browser context using the normal gallery scheduler, with two SRC workers and one WASM worker on this host. Seven complete rounds were specified before navigation started. The versions alternated order, giving 112 navigations in total. Each cell is the median time from navigation until two animation frames after that engine’s final model became ready. Both WASM columns show the reference reader on the corresponding version’s page. The gallery WebGL2 canvases reported ANGLE’s Metal renderer on an Apple M3 Max, at device pixel ratio 1.

| Gallery | 0.0.69 SRC (s) | 0.0.69 WASM (s) | 0.0.70 SRC (s) | 0.0.70 WASM (s) |
| --- | ---: | ---: | ---: | ---: |
| PCB components | 4.646 | 6.570 | 4.524 | 6.625 |
| STEP Tools AP203 | 13.847 | 15.546 | 13.264 | 15.488 |
| Retired group B | 1.330 | 1.471 | 1.285 | 1.456 |
| Retired group S | 1.112 | 1.212 | 1.160 | 1.254 |
| Retired group M | 1.340 | 1.272 | 1.256 | 1.265 |
| NIST AP203 geometry only | 2.700 | 2.728 | 2.698 | 2.729 |
| NIST AP203 with PMI | 1.724 | 2.223 | 1.724 | 2.223 |
| NIST AP242 with PMI | 4.395 | 6.539 | 4.280 | 6.497 |
| **Median eight-gallery sum** | **31.042** | **37.596** | **30.222** | **37.607** |

The total takes the median of the eight-gallery sums from each round. SRC’s median total was 2.64% lower than in 0.0.69. On the 0.0.70 pages, SRC’s median displayed completion time matched or beat WASM in all eight galleries. [All 112 navigations](evidence/README.md#2026-11-27-070-gallery-navigation-csv)

### Group M in the eight-gallery run

The first three rounds are shown for continuity with the 0.0.69 study. The seven-round result uses every scheduled navigation. The paired difference compares the two engines on the same page.

| 0.0.70 subset | SRC median (ms) | WASM median (ms) | Median paired SRC minus WASM (ms) | SRC faster / tied / slower |
| --- | ---: | ---: | ---: | ---: |
| First three rounds | 1,248.90 | 1,263.90 | −15.80 | 3 / 0 / 0 |
| All seven rounds | 1,256.50 | 1,265.20 | −15.80 | 5 / 1 / 1 |

The median eight-gallery sum across the first three rounds was 30.520 s on 0.0.69 and 29.639 s on 0.0.70. Their same-page WASM totals were 37.120 and 37.272 s. All eight 0.0.70 gallery medians also beat WASM in those first three rounds. [First three rounds](evidence/README.md#2026-11-27-070-gallery-navigation-first-three-csv)

## Independent NIST AP242 worker comparison

Eight fresh worker sets imported NIST CTC 05 AP242 with 0.0.69, 0.0.70 and shipping WASM. Each worker completed four warm-ups and seven measured reads. The warm medians were 266.05, 253.35 and 201.75 ms respectively. The median paired change from 0.0.69 was -13.55 ms. The updated JS importer finished sooner in 44 of 56 reads and 7 of eight worker-set medians. All three engines returned identical complete results on every read. [All NIST worker reads](evidence/2026-11-27-070-nist-worker-repeats.csv)

Both JS versions use separate array allocation sites in `StepTokenizer.#readAggregate` and `#readReferenceAggregate` for numeric and reference aggregates. The 0.0.69 controlled test on this same NIST model measured 288.25 ms with a shared allocation site and 267.00 ms with separate sites. [0.0.69 parser allocation trial](evidence/2026-11-27-069-parser-allocation-ctc05.csv)

## Cold loads for group M

Twelve paired fresh-context loads alternated which JS version ran first. Each page rendered its own SRC and shipping WASM panels. The displayed-completion timer ended two animation frames after the final card became ready.

| Measurement | 0.0.69 | 0.0.70 |
| --- | ---: | ---: |
| SRC displayed completion, median (ms) | 1,340.70 | 1,295.45 |
| WASM displayed completion on the same pages, median (ms) | 1,265.70 | 1,305.55 |
| Median paired SRC minus WASM (ms) | +66.85 | −16.95 |
| SRC faster / same frame / slower than WASM | 0 / 0 / 12 | 8 / 3 / 1 |
| Median SRC minus WASM when the final card became ready (ms) | +75.75 | −18.10 |

On 11 of 12 pages, 0.0.70 finished displaying the gallery in the same frame as WASM or sooner. The final SRC card became ready ahead of WASM on 9 of 12 pages. The median paired change between JS versions was −66.55 ms. The paired shift for WASM across those page loads was +33.65 ms. [All 12 paired navigations](evidence/README.md#2026-11-27-070-nine-model-cold-csv)

## Surface projection and wire healing

- **B-spline point evaluation.** Polyline projection and the global distance search both sample internally extracted isoparametric curves repeatedly. The JS adaptor retains the polynomial coefficients and active span for point evaluation, including explicit trim bounds. Of 947,053 curve-adaptor point evaluations in the 0.0.69 M8 import, 431,369 came from the projection segment search and 134,913 from global extrema. All 6,108 captured M8 projections matched exactly, including coordinates, parameter, residual, distances and signed zeros. Across nine warmed alternating pairs, the median for the captured projections fell from 80.8 to 68.9 ms. An earlier isolated Chrome trial lowered whole-import M8 median time from 630.35 to 591.50 ms, with all 12 paired reads faster.
- **Curve derivatives.** The internal evaluator computes first and second derivatives from the normalized polynomial for the active span. It evaluates derivatives locally at trim endpoints and applies the rational conversion for weighted curves. Inside a non-rational span, a Newton callback can reuse the residual and tangent it just evaluated with the second derivative. All 840 derivative checks against the compiled build and all 6,108 recorded M8 projections matched, including signed zero. An independent three-build Chrome test measured M8 medians of 520.40 ms for the control, 512.30 ms for the first derivative change and 506.30 ms with paired evaluation. The final build was 9.80 ms faster than the control by paired median and won 16 of 18 reads. All 72 results matched.
- **Cubic curve values.** The Cartesian cubic de Boor evaluator performs the three, two and one knot blends directly. It avoids allocating copies of the four poles, the work buffer and the knot window. All 65,678 captured M5 evaluations and 100,535 M8 evaluations were byte-identical. In four fresh Chrome worker pairs against the preceding projection changes, this reduced M8's paired median import time by 15.65 ms. M5 split evenly at six faster and six slower reads.
- **Repeated isoparametric projections.** The isoparametric projection can revisit a fixed U or V while projecting one target. Each private solve retains the most recent projection for each direction and compares the fixed parameter with `Object.is`. M8 repeated 648 such visits, including 600 global roots. In a four-worker-pair Chrome comparison against the point-evaluator change alone, this saved a further 14.65 ms per M8 import by paired median. Ten of 12 paired readings improved, and every result matched.
- **Toroidal projection of trimmed curves.** The lookup identifies private trimmed B-splines by their original basis and the exact effective parameter interval. Distinct trims and independent public evaluators keep their original behavior. M9's Chrome median fell from 158.65 to 151.95 ms in an isolated trial, with a median paired saving of 3.10 ms. All 12 readings improved.
- **Repeated surface projections.** A private surface of revolution can receive the same unseeded point-to-surface projection request from multiple transfer steps. The lookup retains the full solve for the same working support, precision and binary64 coordinates, distinguishes signed zeros and returns fresh coordinates to each caller. On M7, 135 of 189 requests repeated an earlier solve. In a pilot Chrome build, M7 took 293.05 ms on 0.0.69 and 255.30 ms on the candidate. All 12 paired reads improved, with a median paired saving of 43.45 ms.
- **Extrema on surfaces of revolution.** A private extrema scan reuses the meridian point at a lattice V coordinate when varying the angle. The fixed-axis transformation follows the arithmetic order, including signed zero. On M7, 62,154 of 63,212 probes used a lattice V, and 37 of 54 scans had eligible private geometry. Median time in the seed search fell from 53.84 to 36.26 ms on first imports and from 27.67 to 18.97 ms on warmed imports. The complete M7 output matched the comparison build.
- **Meridian ownership.** The importer converts a STEP line's direction before using it as a meridian of revolution. The JS reader now keeps its original private source descriptor for non-line meridians, allowing 17 more of M7's 54 scans to use their private geometry. An incremental Chrome comparison lowered the M7 worker median from 216.20 to 206.95 ms, with all 12 paired reads faster.
- **Pcurve generation on cylinders.** The pcurve fitter samples a 3D curve at lattice parameters while projecting it onto the cylindrical support. Retaining the private curve values at those parameters reduced 3D point evaluations from 50,527 to 17,544 on M5 and from 10,329 to 6,294 on M8. B-spline points matched the compiled build for five trim and scale variants. Repeated projections of the same private edge onto the same cylindrical support can also reuse a completed pcurve approximation fit. Matching includes the trimmed interval and topology repair inputs. Each face receives an independent evaluator and editable poles from a compact numeric snapshot. Matching the actual curve and range selected after topology replacement allowed M5 to reuse 559 of 870 projections, up from 407 with compact storage alone. All 152 additional hits matched freshly computed fits. Against compact storage alone, this reduced M5’s median paired import time by 3.05 ms in 12 Chrome reads.
- **Exact surface identity.** During a private STEP transfer without diagnostic observers, surface projection, extrema and pcurve retention share one exact encoding of a transferred support. M8 built 31 full encodings, down from 93. LQFP64 built 772, down from 1,540.
- **Periodic pcurve intersections.** A non-rational B-spline stays inside the convex hull of its poles. After placing its bounds using the same period shift as wire splitting along a line, the importer can exclude crossing a seam when the entire pole interval stays clear of both cuts by the reference tolerance. On `nasty_cheese.stp`, this test excluded 1,715 of 2,885 donor-curve entries. The original intersection solver found zero roots for every excluded entry. Setup on the captured entries fell from about 46 to 19 ms.
- **Adjacent wire tolerances.** During private transferred-wire healing, each pcurve adaptor reuses repeated point and derivative evaluations at the same finite parameter and trim. The intersector still receives independent point and derivative arrays. Across six warmed stage readings, median M8 wire-healing time fell from 39.26 to 32.77 ms, and M7 from 5.34 to 4.09 ms.
- **Outer-wire orientation.** Transfer and meshing now share the private single-wire result of outer boundary test during the same serial import. It checks edge sense, trim, knots, weights and control coordinates in order, including signed zero. The public and diagnostic paths perform the original classification. On `tork.stp`, validating the result took 8.7 ms and avoided 1,016 repeated classifications that took 101.4 ms. On `rear.stp`, validation took 4.4 ms and avoided 286 classifications that took 50.7 ms.
- **Planar wire checking.** Where the planar line and circle wires and their adjacent single-wire cylindrical or conical faces satisfy the reference seam and edge checks, the importer can complete the check without copying the component's topology. The private-geometry and tolerance checks qualified 149 of 277 components on `rear.stp`, covering 2,285 edge incidences.

## Delaunay refinement

- **Link lookup.** The Delaunay vertex insertion continues inserting into the same graph across control passes. When the refinement owns its graph, SRC keeps using its numeric endpoint index. Publishing or forking a graph produces the ordered, writable endpoint map. Rejection callbacks that can inspect it continue to see the live map. On `jack_in_the_box.stp`, the number of compatibility string keys constructed fell from 994,084 to 66,254. Replaying the endpoint operations with all 1,519,309 lookup results checked took 244.81 ms on 0.0.69 and 151.40 ms with private ownership.
- **Triangle export.** A private control pass writes oriented element nodes directly into the flat index array in reference domain order. Across 99 Jack snapshots, all 550,255 visits produced the same ordered element IDs and triangle nodes as the previous exporter. The median time for those exports fell from 105.49 to 66.69 ms. On M8 it fell from 2.28 to 1.54 ms.
- **Minimum-size checks.** Each pass reuses its node-visit array when testing the distance from a candidate to the vertices of the selected triangles. It visits each registered vertex once per candidate, in reference shot-circle order, and preserves the strict squared-distance test. On 39,713 Jack candidates, the checked pass fell from 80.28 to 64.91 ms. On 2,844 M8 candidates, it fell from 4.86 to 2.71 ms. Every decision matched.

## Complete public geometry results

Each of 801 input-and-parameter combinations was imported again with both final SRC and shipping WASM. Each fresh result was checked against the earlier engine-specific receipt. All 801 SRC results matched 0.0.69 and all 801 fresh WASM results reproduced the previous reference output. Direct deep equality between the fresh engines and independent fingerprints both found 781 exact matches. Checks include positions, normals, triangle connectivity, hierarchy, face ranges, colors, signed zero and property order. [Complete results and input hashes](evidence/README.md#2026-11-27-070-whole-result-parity-csv)

| Settings | Exact to 0.0.69 | Exact to shipping WASM |
| --- | ---: | ---: |
| Gallery defaults | 233/233 | 228/233 |
| Millimeters, absolute linear deflection 15, angular deflection 3 radians | 233/233 | 228/233 |
| Inches, bounding-box deflection ratio 0.001, angular deflection 0.65 radians | 233/233 | 229/233 |
| Additional centimeter, meter and foot units with relative and absolute deflections | 102/102 | 96/102 |
| **Total** | **801/801** | **781/801** |

All 20 differences came from the five documented reference cases. No new differences were found. [Affected models and settings](evidence/2026-11-27-070-reference-exceptions.csv)

## Rendering and calibrated reference views

All 466 SRC and WASM cards rendered across the 233 models. Every capture and every camera on each side matched the corresponding side in 0.0.69. Comparing SRC directly with WASM, 229 of 233 fixed-size 560 × 420 frames and 229 displayed viewports were pixel-identical. Camera settings matched on 231 models. Every difference belonged to a documented reference case. There were zero blank views, page errors or failed requests. [Per-model camera, viewport and frame digests](evidence/README.md#2026-11-27-070-gallery-rendering-csv)

The five STEP Tools reference corrections are `filler`, `piston`, `socks`, `st203-bapl` and `tork`. The earlier reference investigations document which STEP geometry differs and why SRC retains it. [Oriented face references](2026-11-19-oriented-step-face-references.md) · [Extrusion lengths and construction wires](2026-11-19-step-extrusion-and-wire-reference.md) · [Closed spline trims](2026-11-19-step-wireframe-reference-views.md)

These models were also checked at 37 calibrated poses. At every pose, both the SRC render and the independent reference panel had the same pixel digest as their 0.0.69 counterpart. [All 37 pose comparisons](evidence/2026-11-27-070-reference-poses.csv)

## Source and distribution

The reference implementation used for source comparisons is kernel commit `8078ff55f285d1eec707c4f847653e4f444a6e1c`. Gallery timings and complete geometry checks used the shipping WebAssembly with SHA-256 `e43c3ceb749c2e848d76f0b69cf23d43816ae56c73e1c645cf747fac6d70d6bf`. The 0.0.70 shared JavaScript module had SHA-256 `3f9e7c5d5f46b6976329363ee824f825c8a0d1d5d5423eacbe1d9ebcb0ee3b29`. The corresponding 0.0.69 module had SHA-256 `c7df7ae3b78cfaadeab0ba6be34c324ef71f8c6b9a3e26f95eebaefc52d39515`.

## Focused geometry checks

Twelve complete imports of Jack, M8, M9 and NIST CTC 05 AP242 compared the refinement changes with 0.0.69 and shipping WASM at gallery defaults, coarse absolute deflection and a tighter relative deflection with inch output. Every complete public result matched. Trace-enabled WASM also confirmed the surface-node replay decisions and pre-control triangle connectivity on a pair of mixed trimmed faces. The periodic intersection and support-identity changes matched complete 0.0.69 and WASM results on M8, LQFP64, `rear.stp` and `nasty_cheese.stp` at two settings apiece.

## Module loading

An import audit covered 1,949 maintained JavaScript modules and three inline module scripts. It removed 604 unused bindings and retained seven explicit side-effect imports needed to initialize B-spline pcurve samplers. Checking the graph from each module root preserved registration and bootstrap order. All 22 library modules touched by that audit loaded in fresh Node processes, and five targeted pcurve tests passed. A second pass consolidated duplicate import statements in 13 library modules and four tests, preserving their named bindings, re-exports and first module-request order. All 29 tests directly affected by that cleanup passed. The built public ESM entries for both versions exposed the same eight named exports. The final audit covered 1,971 source files and inline modules with 12,314 imported bindings. It found zero unused bindings or duplicate import declarations.

## Experiments excluded from the release

A separate trial kept the initial gallery assignments and sorted the remaining imports by file size. On group M the median paired change in cold SRC completion time was an increase of 26.6 ms, with four of six pairs slower. The release retains the gallery's existing assignment order.

Retaining the four exact isoparametric boundary curves of each private B-spline pole net sped up that projection stage on M8 and LQFP64. In four independent Chrome worker pairs, M8 split evenly at six faster and six slower reads. The median paired change was 1.0 ms slower. The release uses the existing boundary-curve lifetime.

A parser trial classified ASCII characters directly and deferred allocation of record argument and diagnostic strings. It preserved all 1,239,211 records in 233 documents and all 26,320 strict and recovery comparisons. Parsing alone was faster on M8, LQFP64, `rear.stp` and NIST CTC 05 AP242. Cold loads for group M and independent whole-import reads on LQFP64 and NIST CTC 05 AP242 showed mixed timings. The release retains the 0.0.69 parser.

On M8 only 29 of 616 unseeded B-spline requests across independent evaluator contexts repeated. All 616 were unique within their own contexts. Those repeats accounted for 13.1 ms of instrumented work, and the release retains per-context evaluation.

## Test suites

`npm run test:src` passed 5,473 of 5,487 tests, with 11 skipped and three TODOs. The consolidated `npm test` passed 5,501 of 5,516 tests, with 12 skipped and three TODOs. Both commands exited successfully with zero failures and zero cancellations.
