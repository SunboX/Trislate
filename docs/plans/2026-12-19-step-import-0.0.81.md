# Cold STEP imports in 0.0.81

SRC matched or beat shipped WASM on **192 of 233** cold imports. The 0.0.80 control did so on 190 in the same measurements. **41 models still took longer**. The summed cold medians were 55.116 seconds for 0.0.81, 55.906 seconds for 0.0.80 and 65.839 seconds for WASM. This gives a 1.4% decrease from the JS control and 16.3% less time than WASM in aggregate.

[Full comparison by model](evidence/README.md#2026-12-19-081-cold-csv) · [Six additional rounds on the original 49](evidence/README.md#2026-12-19-081-focused-csv)

## The earlier 49

Nine of the 49 models that missed the target in [0.0.80](2026-12-19-step-import-0.0.80.md) reached it in the new full run. The old bundle itself reached it on ten of those 49 when measured alongside 0.0.81. Of the other 184 models, only `nist_ctc_05_asme1_ap242-e1.stp` missed the target in this run, by 5.6 ms. Timing variation alone can change which engine wins a close comparison.

| Cold measurements | Models | 0.0.80 ms | 0.0.81 ms | WASM ms | 0.0.80 ≤ WASM | 0.0.81 ≤ WASM | 0.0.81 ≤ 0.0.80 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Earlier 49 in the full run | 49 | 17,593.0 | 17,327.4 | 15,744.0 | 10 | 9 | 38 |
| Other 184 in the full run | 184 | 38,312.5 | 37,788.8 | 50,095.4 | 180 | 183 | 135 |
| Earlier 49 measured separately | 49 | 17,675.0 | 17,499.1 | 15,647.5 | 6 | 5 | 35 |

The additional rounds interleaved all three engines for each model, covering all six possible orders. The JS change reduced the summed medians by 175.9 ms across these 49. Only `nist_ftc_11_asme1_rb.stp` reached the WASM target in every round. Another 39 models trailed WASM every time, and nine changed order. These measurements are independent of the full table. They never replace individual timings in that table.

In this focused sample, 35 imports got faster and 14 got slower than 0.0.80. The biggest increases against 0.0.80 were `M8` (+4.7 ms) and `SO16NB` (+4.1 ms). On the 45 identical-result pairs the JS cold sum fell from 13,874.7 to 13,754.2 ms. WASM took 12,590.8 ms. Loading the JS engine alone cost 1,293.9 ms across those 45, versus 915.9 ms for WASM. Of the 44 models slower than WASM in this sample, five met the target on the first call alone. For the other 39, first execution also took longer than WASM. The largest cold gaps with identical output were `nist_ctc_02_asme1_rc.stp` (69.4 ms) and `unterlaf.stp` (66.1 ms).

## Cold results across all 233

Each row sums per-model medians for that group. Cold time includes loading the engine and the first call on a fresh worker. The CSV files report differences in milliseconds. A positive gap means the current JS took longer.

| Folder | Models | 0.0.80 ms | 0.0.81 ms | WASM ms | 0.0.80 ≤ WASM | 0.0.81 ≤ WASM | 0.0.81 ≤ 0.0.80 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 34 | 9,306.3 | 9,257.4 | 11,490.6 | 28 | 27 | 21 |
| steptools-ap203 | 54 | 21,159.4 | 20,831.4 | 23,978.5 | 41 | 42 | 41 |
| Retired group B | 74 | 6,651.9 | 6,535.5 | 8,685.7 | 72 | 73 | 59 |
| Retired group S | 30 | 3,640.0 | 3,607.7 | 3,873.7 | 21 | 21 | 21 |
| Retired group M | 9 | 2,068.3 | 2,006.3 | 1,918.5 | 4 | 4 | 8 |
| nist-pmi-ap203-geometry-only | 11 | 3,903.8 | 3,865.8 | 3,928.0 | 6 | 6 | 7 |
| nist-pmi-ap203-with-pmi | 5 | 2,331.1 | 2,263.0 | 2,723.5 | 5 | 5 | 4 |
| nist-pmi-ap242-with-pmi | 16 | 6,844.7 | 6,749.1 | 9,240.9 | 13 | 14 | 12 |
| All eight | 233 | 55,905.5 | 55,116.2 | 65,839.4 | 190 | 192 | 173 |
| Identical public results | 228 | 51,364.3 | 50,649.6 | 61,836.4 | 189 | 191 | 168 |

| Operation | Models | 0.0.80 ms | 0.0.81 ms | WASM ms | 0.0.80 ≤ WASM | 0.0.81 ≤ WASM | 0.0.81 ≤ 0.0.80 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Load | 233 | 6,598.0 | 6,583.4 | 4,897.1 | 2 | 0 | 126 |
| First call | 233 | 49,279.8 | 48,508.9 | 60,899.6 | 195 | 196 | 187 |
| Load and first call | 233 | 55,905.5 | 55,116.2 | 65,839.4 | 190 | 192 | 173 |
| Immediate repeat | 233 | 28,127.0 | 27,728.8 | 35,878.5 | 176 | 179 | 186 |

The largest cold gap was `tork.stp` (540.4 ms). On the 228 pairs with identical public results, 37 were slower, led by `unterlaf.stp` (69.8 ms).

### Repeatability

A folder received one complete rerun when any engine's slowest round total exceeded its fastest by more than 10%. This follows the 0.0.80 procedure. The full table uses all three new rounds for each affected folder regardless of the outcome. The remaining folders kept their first three rounds.

| Folder | Initial maximum spread | Repeat maximum spread | Initial 0.0.80 ms | Initial 0.0.81 ms | Initial WASM ms | Initial 0.0.81 ≤ WASM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Retired group S | 10.9% | 3.9% | 3,956.0 | 3,921.0 | 4,228.1 | 21/30 |
| nist-pmi-ap203-geometry-only | 17.4% | 6.9% | 4,151.0 | 4,177.7 | 4,062.0 | 6/11 |

Before any reruns the full set measured 56,468.7 ms for 0.0.80, 55,741.4 ms for 0.0.81 and 66,327.8 ms for WASM. The new bundle met the cold target on 192 models in that first pass. Across the final three rounds, 188 models met the target every time, 36 missed every time, and 9 changed order.

### Additional checks outside the earlier 49

I rechecked the five largest increases against the JS control outside the earlier 49, plus the single new miss against WASM. The check used all six engine orders and left the full results unchanged. Only `PDFN5x6` still had a slower median than 0.0.80. Its first-run increase fell from 10.6 to 2.5 ms. On `nist_ctc_05_asme1_ap242-e1`, JS took 6.0 ms less for the first import itself, but loading the engine took 8.6 ms longer. `B18` also missed the target during this separate check.

| Model | Full run JS change, ms | Recheck 0.0.80, ms | Recheck 0.0.81, ms | Recheck WASM, ms |
| --- | ---: | ---: | ---: | ---: |
| `B18` | +4.7 | 138.9 | 138.4 | 130.0 |
| `nist_ctc_05_asme1_ap242-e1.stp` | +2.1 | 400.4 | 400.0 | 397.5 |
| `nist_ctc_04_asme1_rd.stp` | +7.1 | 513.4 | 505.1 | 540.3 |
| `PDFN5x6.step` | +10.6 | 291.3 | 293.8 | 341.1 |
| `nist_ftc_09_asme1_ap242-e1.stp` | +6.3 | 273.1 | 267.9 | 769.1 |
| `ESP_12.step` | +12.3 | 937.5 | 920.3 | 1422.4 |

### Measuring the cost of the missing face occurrences

The reference reader skips some oriented faces on three inputs. This **separate diagnostic** compares SRC on the original to WASM on both the original and the equivalent in-memory STEP construction. The equivalent reference result had to match the complete JS output before timing. Each column gives the median of six cold rounds in milliseconds.

| Input | SRC original | WASM original | WASM with all face uses |
| --- | ---: | ---: | ---: |
| filler.stp | 196.6 | 150.4 | 186.3 |
| piston.stp | 373.6 | 241.8 | 339.0 |
| tork.stp | 1430.6 | 932.2 | 1516.4 |

When both results contained all authored faces, SRC led by 85.8 ms on `tork` and trailed by 34.6 ms on `piston` and 10.3 ms on `filler`. Materializing face occurrences also changes the record stream, so these differences describe the equivalent inputs and cannot isolate the time spent on individual faces.

## Gallery display

SRC displayed the first model sooner on all eight pages and finished sooner on three. The summed completion times differed by 54.6 ms, less than 0.4%. These are three-navigation medians in milliseconds per folder. Completion includes two frames after the final card was ready.

| Folder | First SRC | First WASM | Complete SRC | Complete WASM |
| --- | ---: | ---: | ---: | ---: |
| pcb-components | 243.9 | 247.3 | 2646.4 | 2713.0 |
| steptools-ap203 | 274.3 | 281.6 | 5162.5 | 5345.8 |
| Retired group B | 168.3 | 194.2 | 776.2 | 682.0 |
| Retired group S | 186.4 | 215.9 | 713.7 | 647.1 |
| Retired group M | 206.8 | 252.8 | 714.9 | 613.3 |
| nist-pmi-ap203-geometry-only | 322.7 | 365.7 | 1346.9 | 1165.3 |
| nist-pmi-ap203-with-pmi | 338.2 | 480.1 | 1062.9 | 1012.9 |
| nist-pmi-ap242-with-pmi | 305.8 | 364.9 | 2014.0 | 2312.7 |
| All eight | 2046.4 | 2402.5 | 14437.5 | 14492.1 |

## What changed in SRC

All changes run in the importer. The gallery logic, benchmark worker, reference binaries, reference digests and STEP inputs stayed unchanged. The default STEP reader keeps no model result between calls.

- **STEP references.** The private linker indexes parser-owned records by numeric label. It checks the full label and falls back to the original map on collisions. The number of slots depends on the record count, so a large label cannot cause a large allocation. The linking pass detects oriented face occurrences, so it only needs a second traversal when an occurrence needs expansion. Duplicate-label recovery and caller-owned records retain their original resolution paths.
- **Wire repair.** Edge intersection check evaluates the UV gap once per adjacent pair after finding a middle transition inside both trim ranges. Adopting that order avoids the two endpoint evaluations and surface resolution queries for simple endpoint contacts. Each accepted crossing still uses the original pair threshold, while subsequent repairs see the updated shared tolerances.
- **B-spline evaluation.** For linear and quadratic B-splines, direct point evaluation preserves the reference order of multiplications and additions, rational division and the signed-zero behavior of Cartesian poles. Other degrees continue through the general evaluator.
- **Projection.** Private B-spline supports can share boundary isocurves within one surface state. An extrusion projection still tries the supplied Newton seed first. A failed seed can reuse the unseeded projection for the same surface, target and precision. Exposing the geometry to diagnostics disables this reuse.
- **Curve sampling.** Circular edges share normalized parameter intervals and previously evaluated working points with the same precision and placement. A shared B-spline edge can reuse a split polygon within the same private wire revision when ordered owners, signed parameters and every deflection input still agree. Revised wires, new owners and observed inputs force a fresh evaluation. Reversing the traversal never mutates a retained polygon.
- **Periodic seams.** Repeated wire projections use the effective donor policy. Private torus cuts can read existing pcurves directly. The public helper still copies mutable data, and the cut query only exports new points or scalar values.
- **Triangulation.** The mesh node insertion uses the range splitter's working coordinates for insertion. The private Watson path keeps these coordinates and the original evaluation UVs. It omits an unused second scaled copy in source units, including during later control batches. Ordinary triangulation callers retain both arrays.

### Checks on individual operations

The following measurements isolate individual operations. End-to-end timings appear above.

| Check | Observation |
| --- | --- |
| STEP linking across 18 inputs | 91.6 to 76.7 ms in the linking stage |
| Adjacent wire gap tests across the 16 largest earlier cold gaps | 16,828 to 508 with identical full results |
| Linear and quadratic point evaluation | 165,316 evaluations matched the previous reducer and 88 probes matched geometry kernel |
| Projection on a trimmed extrusion | 469 to 139 unseeded calls with all 544 UV results unchanged |
| Boundary isocurves | 1,193 identical decisions and outputs |
| Periodic repair | 7,326 identical intermediate records |
| Triangulation | 396 differential checks. On `tork`, source-space scale calls fell from 57,114 to zero |

I discarded a prototype that overlapped module loading with STEP transfer. It changed when the importer observed caller mutations. Further name minification and broader wire caching did not produce consistent gains.

I also tried consolidating document scans into a private topology index. Across 17 models, the summed median time spent in the affected stage fell from 30.6 to 14.6 ms in warmed Node tests. In fresh Chrome workers the prototype took 7,711.1 ms across eight inputs. Two byte-identical copies of the unchanged bundle took 7,700.6 and 7,641.9 ms. The prototype was fastest in 16 of 48 comparisons and slowest in 16. I excluded it from the library.

## Geometry checks

The full result comparison covers positions, normals, connectivity, face ranges, unused nodes, units, colors and hierarchy. All 699 public results equaled both 0.0.80 and the checked-in reference. A separate direct comparison on the original input bytes found the following matches.

| Parameters | Exact with shipped WASM | Exact with 0.0.80 |
| --- | ---: | ---: |
| Defaults | 228 / 233 | 233 / 233 |
| Absolute deflection 15, angle 3 | 228 / 233 | 233 / 233 |
| Inch output, relative deflection 0.001, angle 0.65 | 229 / 233 | 233 / 233 |

I reran the [reference checks for all 14 differences](2026-12-19-step-import-0.0.79.md#reference-comparison). Each complete JS result on the original bytes matched shipped WASM on the equivalent STEP construction. These diagnostic inputs exist only in memory. The full and focused performance tables both use the original bytes.

- Explicit oriented face occurrences restore 19, 66 and 529 faces for `filler`, `piston` and `tork`. Shipped WASM reads 11, 38 and 310 from the original files.
- Correct working-unit extrusion limits restore the specified 15.24 mm trim for `socks`. Inch output already agrees.
- Disambiguating the unused end pole of the closed spline in `st203-bapl` leaves the active interval unchanged and resolves the competing seam projections.

All 466 cards rendered across the eight URLs. Every pair with matching engine results had identical pixels and metadata. One extra pair, `socks`, had identical pixels despite a difference in the result. Comparing 0.0.81 with 0.0.80 showed no changes to any frame, camera, color or geometry totals. All 37 calibrated views matched the previous build. Scrolling, dragging each viewport and resizing also passed.

### Wider fixture set

Across [2,791 historical fixtures](evidence/README.md#archived-recovery-inputs) at the same three settings, every one of the 8,371 completed mesh hashes matched 0.0.80. Both engines timed out on the inch runs of `Gn096.stp` and `N114.stp`. The shipped WASM build threw on another 27 inputs. Of the 8,344 comparable cases, 7,505 matched WASM and 839 had pre-existing differences. These checks cover mesh hashes, a narrower comparison than the full public results above.

### Test suites

| Command | Passed | Failed | Skipped | TODO |
| --- | ---: | ---: | ---: | ---: |
| `npm run test:src` | 6,784 | 0 | 11 | 3 |
| `npm test` | 6,812 | 0 | 12 | 3 |

## Measuring the generated scenes

With a copy of the previous release containing its `src/` directory, run `npm run bench:bundle -- root-c80 --source /path/to/0.0.80`. Build the current bundle with `npm run build:src` and serve the checkout with `npm run bench:browser`. Use the generated `step-scenes` gallery in the [current manifest](../../test/testfiles/models-manifest.json). The tables above retain the original eight groups.

```sh
for order in root-c80,dist,wasm dist,wasm,root-c80 wasm,root-c80,dist
do
    npm run bench:headless -- cold "engines=$order&folders=step-scenes&rounds=1"
done
```

The [cold worker](../../tools/browser-bench/cold-worker.js) fetches the same STEP file before starting its clock. A new worker loads each engine and calls `ReadStepFile` with fresh bytes and default parameters. Cold time measures from engine loading through the first completed import. The immediate second import is timed separately. Cold medians use the combined duration in each round, so adding the independently calculated load and first-read medians may give a different result. Starting the worker, fetching the model and drawing it are outside this timing.

The full comparison uses three fresh browser launches per folder with each engine in each position once. The additional historical check used the 49 positive cold gaps in the [0.0.80 report](evidence/README.md#2026-12-19-080-cold-csv), sorted by descending gap. It ran the same worker serially for all three engines on each model before advancing to the next model. Six rounds used all six engine permutations for every model. The starting model advanced by seven entries per round. Each engine started twice, ran second twice and finished last twice. The reported medians come from those six samples per engine. Wins per round are counted before rounding to tenths of a millisecond.

For the historical display timings, both engines ran concurrently for three rounds. The measurements included resource loading, worker startup, queueing and drawing. See [performance tooling](../performance-tooling.md) for the public digest and reference corpus commands.
