# Cold STEP imports in 0.0.83

SRC matched or beat shipped WASM on **191 of 233** cold imports. The 0.0.82 control did so on 189 in the same measurements. **42 models still took longer.** The summed cold medians were 54.564 seconds for 0.0.83, 54.592 seconds for 0.0.82 and 65.296 seconds for WASM. The 0.05% difference from the JS control is within timing variation. The summed cold medians were 16.44% lower than WASM. The AP242 folder exceeded the repeatability threshold on both attempts.

[Full comparison by model](evidence/README.md#2026-12-19-083-cold-csv) · [Six more rounds on the original 42](evidence/README.md#2026-12-19-083-focused-csv)

## The earlier 42

Four models from the [previous 42](2026-12-19-step-import-0.0.82.md) reached the target in the full run. They were `S40`, `nasty_cheese`, `gehaeuse` and `B46`. The 0.0.82 control reached the target on three of the 42 in the same measurements. Four models from the other 191 missed the target with 0.0.83. Those were `B25`, `0603`, AP242 `FTC10` and AP242 `STC07`.

| Cold measurements | Models | 0.0.82 ms | 0.0.83 ms | WASM ms | 0.0.82 ≤ WASM | 0.0.83 ≤ WASM | 0.0.83 ≤ 0.0.82 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Earlier 42 in the full run | 42 | 14,661.0 | 14,519.0 | 13,139.7 | 3 | 4 | 24 |
| Other 191 in the full run | 191 | 39,930.5 | 40,045.0 | 52,156.1 | 186 | 187 | 117 |
| Earlier 42 measured separately | 42 | 14,348.3 | 14,239.8 | 12,611.7 | 0 | 1 | 29 |
| Identical public results in the separate check | 39 | 12,349.5 | 12,283.2 | 11,263.1 | 0 | 1 | 26 |

A separate check interleaved all three engines for each model, covering all six possible orders. **29 models got faster and 13 got slower** compared with 0.0.82. The summed medians fell by 108.5 ms (0.76%). The largest gains were 33.8 ms on `tork`, 17.2 ms on AP203 geometry-only `CTC02` and 11.5 ms on `SOP-8`.

Only **`SOP-8`** beat WASM on median cold time in the separate check, by 0.7 ms. No model met the target in all six rounds, and 35 missed it every time. These results are independent of the full table.

Engine loading took 1,180.5 ms across these inputs versus 804.9 ms for WASM. The first call alone met the target on 6 models. The table below lists the six largest remaining gaps in this focused check.

| Model | Same output as WASM | 0.0.82 ms | 0.0.83 ms | WASM ms | JS change ms | Gap to WASM ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `steptools-ap203/tork.stp` | No | 1432.8 | 1399.0 | 950.4 | -33.8 | 448.6 |
| `steptools-ap203/piston.stp` | No | 366.9 | 359.9 | 241.3 | -7.0 | 118.6 |
| `pcb-components/CK-6.35-636-6P.step` | Yes | 408.8 | 405.9 | 347.1 | -2.9 | 58.8 |
| `nist-pmi-ap203-geometry-only/nist_ftc_10_asme1_rb.stp` | Yes | 431.4 | 424.5 | 370.3 | -6.9 | 54.2 |
| `nist-pmi-ap242-with-pmi/nist_ftc_07_asme1_ap242-e2.stp` | Yes | 620.8 | 631.0 | 578.8 | 10.2 | 52.2 |
| `nist-pmi-ap203-geometry-only/nist_ftc_07_asme1_rd.stp` | Yes | 411.5 | 413.5 | 361.5 | 2.0 | 52.0 |

### Twelve more rounds on possible regressions

Four inputs were more than 4 ms slower than the previous JS build in the separate six-order check or trailed it in at least five of the six rounds. Repeating each engine order twice gave the following medians in milliseconds. The initial slowdown on `S44` reversed. `M9` and `S43` remained slightly slower than the control. WASM finished sooner in every round for all four inputs.

| Model | Six-round JS change | 0.0.82 | 0.0.83 | WASM | Twelve-round JS change |
| --- | ---: | ---: | ---: | ---: | ---: |
| `nist-pmi-ap242-with-pmi/nist_ftc_07_asme1_ap242-e2.stp` | +10.2 | 621.9 | 617.3 | 567.1 | -4.6 |
| `M9` | +5.5 | 226.6 | 227.7 | 186.8 | +1.1 |
| `S43` | +0.9 | 153.9 | 154.9 | 133.5 | +1.0 |
| `S44` | +5.6 | 147.7 | 146.2 | 129.7 | -1.5 |

### First use on identical results

On the 39 focused inputs with identical public output, 15 trailed WASM on cold time and caught up on the immediate repeat. Each row sums separate per-model medians, so load and first call can differ slightly from the combined time.

| Operation | 0.0.83 ms | WASM ms | Difference ms | 0.0.83 ≤ WASM |
| --- | ---: | ---: | ---: | ---: |
| Load | 1,094.1 | 746.6 | +347.5 | 0 |
| First call | 11,184.9 | 10,508.4 | +676.5 | 6 |
| Load and first call | 12,283.2 | 11,263.1 | +1,020.1 | 1 |
| Immediate repeat | 5,905.4 | 6,052.9 | -147.5 | 16 |

## Cold results across all 233

Each row sums per-model medians for that group. Cold time includes loading the engine and the first call on a fresh worker. The CSV files report differences in milliseconds. A positive gap means the current JS took longer.

| Folder | Models | 0.0.82 ms | 0.0.83 ms | WASM ms | 0.0.82 ≤ WASM | 0.0.83 ≤ WASM | 0.0.83 ≤ 0.0.82 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 34 | 8,933.2 | 8,900.5 | 10,825.1 | 25 | 26 | 18 |
| steptools-ap203 | 54 | 20,015.7 | 19,841.7 | 22,995.2 | 42 | 44 | 31 |
| Retired group B | 74 | 6,596.4 | 6,518.9 | 8,584.8 | 71 | 71 | 51 |
| Retired group S | 30 | 3,875.0 | 3,838.1 | 4,344.1 | 21 | 22 | 20 |
| Retired group M | 9 | 2,109.6 | 2,083.4 | 2,094.8 | 4 | 4 | 8 |
| nist-pmi-ap203-geometry-only | 11 | 4,096.0 | 4,017.7 | 4,186.5 | 6 | 6 | 9 |
| nist-pmi-ap203-with-pmi | 5 | 2,223.6 | 2,201.7 | 2,720.9 | 5 | 5 | 3 |
| nist-pmi-ap242-with-pmi | 16 | 6,742.0 | 7,162.0 | 9,544.4 | 15 | 13 | 1 |
| All eight | 233 | 54,591.5 | 54,564.0 | 65,295.8 | 189 | 191 | 141 |
| Identical public results | 228 | 50,288.5 | 50,343.7 | 61,397.0 | 187 | 189 | 139 |

| Operation | Models | 0.0.82 ms | 0.0.83 ms | WASM ms | 0.0.82 ≤ WASM | 0.0.83 ≤ WASM | 0.0.83 ≤ 0.0.82 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Load | 233 | 6,635.0 | 6,660.2 | 4,915.1 | 0 | 1 | 110 |
| First call | 233 | 47,946.0 | 47,880.7 | 60,352.9 | 202 | 200 | 152 |
| Load and first call | 233 | 54,591.5 | 54,564.0 | 65,295.8 | 189 | 191 | 141 |
| Immediate repeat | 233 | 27,037.6 | 27,028.8 | 35,823.0 | 183 | 188 | 162 |

The largest cold gap was `tork.stp` (417.2 ms). On the 228 pairs with identical public results, 39 were slower, led by `0805.step` (63.4 ms).

### Repeatability

A folder received one complete rerun when any engine's slowest round total exceeded its fastest by more than 10%. This follows the 0.0.82 procedure. The full table uses all three new rounds for each affected folder regardless of the outcome. The remaining folders kept their first three rounds.

| Folder | Initial maximum spread | Repeat maximum spread | Initial 0.0.82 ms | Initial 0.0.83 ms | Initial WASM ms | Initial 0.0.83 ≤ WASM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| nist-pmi-ap242-with-pmi | 12.0% | 17.7% | 6,406.4 | 6,336.2 | 8,715.1 | 12/16 |

Before any reruns the full set measured 54,255.9 ms for 0.0.82, 53,738.2 ms for 0.0.83 and 64,466.5 ms for WASM. The new bundle met the cold target on 190 models in that first pass.

Across the final three rounds, 181 models met the target every time, 31 missed every time, and 21 changed order.

### AP242 timing variation

The AP242 rerun exceeded the threshold for all three engines. Its 420.0 ms increase against the 0.0.82 control largely offset the 447.5 ms reduction across the other 217 models. The 27.5 ms difference over the full set is too small to establish an overall speedup.

A [separate six-round check on all 16 AP242 inputs](evidence/2026-12-19-083-ap242.csv) ran all three engines on each model before advancing. Every model used all six orders. The starting model advanced by three positions in alphabetical order each round. The largest spread fell to 3.6%. Both JS builds met the WASM target on 15 of 16 inputs. Only `nist_ftc_07_asme1_ap242-e2.stp` still missed, by 45.1 ms. The full table above retains the complete three-round rerun.

| AP242 operation | 0.0.82 ms | 0.0.83 ms | WASM ms |
| --- | ---: | ---: | ---: |
| Cold import | 6,475.0 | 6,424.4 | 9,007.4 |
| First call | 6,031.5 | 5,976.3 | 8,694.3 |
| Immediate repeat | 3,482.5 | 3,443.7 | 6,086.2 |

### Additional checks outside the earlier 42

The six-order check also covered 4 misses outside the earlier 42 and the 5 largest additional increases in cold time versus the control. On recheck, 2 of the 4 misses met the WASM target. Of all 9 rechecked models, 7 were no slower than 0.0.82. The JS change column comes from the full run. All other columns show the separate check. Durations are in milliseconds.

| Model | Full run JS change | 0.0.82 | 0.0.83 | WASM | Rounds ≤ WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| `B25` | +1.7 | 167.2 | 167.5 | 145.1 | 0 / 6 |
| `pcb-components/0603.step` | +1.0 | 144.4 | 143.3 | 142.9 | 2 / 6 |
| `nist-pmi-ap242-with-pmi/nist_ctc_05_asme1_ap242-e1.stp` | +32.4 | 396.1 | 392.9 | 397.2 | 5 / 6 |
| `nist-pmi-ap242-with-pmi/nist_ftc_10_asme1_ap242-e2.stp` | +46.7 | 667.7 | 656.3 | 674.4 | 6 / 6 |
| `nist-pmi-ap242-with-pmi/nist_stc_07_asme1_ap242-e3.stp` | +34.4 | 579.8 | 563.1 | 585.6 | 5 / 6 |
| `steptools-ap203/jack_in_the_box.stp` | +35.1 | 1464.4 | 1448.2 | 1503.9 | 5 / 6 |
| `nist-pmi-ap242-with-pmi/nist_ctc_02_asme1_ap242-e2.stp` | +77.3 | 821.6 | 818.9 | 875.8 | 6 / 6 |
| `nist-pmi-ap242-with-pmi/nist_ctc_04_asme1_ap242-e1.stp` | +76.1 | 560.8 | 561.4 | 622.8 | 6 / 6 |
| `nist-pmi-ap242-with-pmi/nist_stc_10_asme1_ap242-e2.stp` | +35.9 | 490.6 | 483.1 | 777.9 | 6 / 6 |

### Measuring the cost of the missing face occurrences

The reference reader skips some oriented faces on three inputs. This **separate diagnostic** compares SRC on the original to WASM on both the original and the equivalent in-memory STEP construction. The equivalent reference result had to match the complete JS output before timing. Each column gives the median of six cold rounds in milliseconds.

| Input | SRC original | WASM original | WASM with all face uses |
| --- | ---: | ---: | ---: |
| filler.stp | 191.4 | 149.8 | 184.8 |
| piston.stp | 355.5 | 237.8 | 337.2 |
| tork.stp | 1366.3 | 930.8 | 1512.7 |

For `tork`, the reference on the original skips 219 of 529 face occurrences. When both results include all 529, SRC completed 146.4 ms sooner. With equivalent geometry, SRC still took 18.3 ms longer on `piston` and 6.6 ms longer on `filler`. Materializing face occurrences also changes the record stream. These timings describe the equivalent inputs and cannot isolate the time spent on individual faces.

## Gallery display

SRC displayed the first model no later than WASM on 7 pages and completed all cards no later on 4. The summed completion times were 351.3 ms lower for SRC. These are three-navigation medians in milliseconds per folder. Completion includes two frames after the final card was ready.

| Folder | First SRC | First WASM | Complete SRC | Complete WASM |
| --- | ---: | ---: | ---: | ---: |
| pcb-components | 221.4 | 216.7 | 2479.7 | 2579.7 |
| steptools-ap203 | 257.7 | 265.6 | 4964.6 | 5280.5 |
| Retired group B | 164.9 | 199.5 | 748.4 | 665.4 |
| Retired group S | 176.1 | 199.1 | 631.4 | 581.1 |
| Retired group M | 189.3 | 235.1 | 697.7 | 581.9 |
| nist-pmi-ap203-geometry-only | 304.0 | 364.8 | 1263.5 | 1081.0 |
| nist-pmi-ap203-with-pmi | 306.2 | 463.6 | 996.1 | 996.1 |
| nist-pmi-ap242-with-pmi | 260.3 | 333.2 | 1914.9 | 2281.9 |
| All eight | 1879.9 | 2277.6 | 13696.3 | 14047.6 |

## What changed

The changes are in the JavaScript importer. The examples, comparison workers, timers, reference and original STEP files stayed unchanged. SRC retains no geometry or result from one import for use on the next.

- The STEP scanner checks the mantissa as it reads numeric lists. Repeated enumeration values can share a spelling lookup only when the terminating period matches. This preserves the boundaries of STEP tokens and the recovery path for incomplete aggregates.
- Shape healing rejects UV gaps that cannot pass the distance tests in wire gap detection and wire degeneracy check before projecting vertices. The guards apply to private geometry and keep observer and diagnostic behavior.
- When faces share an immutable B-spline edge, approximation error check evaluates the same 3D reference at 23 weighted parameters on both faces. SRC retains one completed set of XYZ values per private curve. A trim or scale change invalidates it. The pcurve and its supporting surface still run independently at every station. Each retained array uses 552 bytes of coordinate storage.
- The surface polynomial evaluator reads four adjacent coefficients per step when the row width permits. Each component retains the multiply and add order of polynomial value evaluation.
- Projection reuses a rejected chord only when the unobserved, nonperiodic owner supplies the same interval and precision to projected line construction. Changed limits, caller-owned results and observed inputs retain their independent checks.
- The extrema grid computes node distances and classifies adjacent edges in one traversal. It applies the block test on first use and falls back to reference edge comparisons when squared distances could overflow. Large-coordinate trials exposed this last case. The corrected traversal matched the reference probe order and roots on five affected supports and the previous implementation on 200 scale-sensitive comparisons.
- Analytic frontier traversal reuses the established wire closure and indexes oriented links. It preserves the first matching link when an edge is retraced and keeps seam copies distinct, following base triangulation.
- Delaunay insertion can append two detached endpoint slots together, keeping the insertion order of mesh link insertion. The workspace reuses its signed links after a cavity closes. Only the active range participates in later cavity operations.
- The output writer resolves an identity placement once for each stored face triangulation, preserving point transformation, unit direction transformation and the bridge's normal orientation. It still creates separately owned output arrays.

### Measurements of individual operations

These timings come from separate experiments. They do not add up to a whole-import speedup.

| Operation | Measured change | Correctness check |
| --- | --- | --- |
| STEP parsing, 20 inputs | 177.3 and 179.7 ms controls, 163.5 ms candidate | All 42 inputs, 10,000 synthetic exchanges and 104,800 numeric or mixed lists |
| Wire healing, four inputs | 47.66 to 22.60 ms | 5,383 matching wire outcomes including the active repairs |
| B-spline reference stations | 1,863 repeated 3D station sequences avoided in 3,726 measurements on five inputs | Exact deviations in replay, fresh and reused curves with different units and trim limits |
| B-spline point evaluation, 108,000 points | 11.9 to 11.3 ms | WASM point grids and 225 scalar polynomial rows |
| Owner chord test, 3,635 calls | 25.7 to 5.7 ms | Reference UVs, poles and knots at two scales |
| Extrema grid CPU time | 84.23 to 76.79 ms | 3,734 ordered seed and probe sequences, plus extreme coordinates |
| Frontier closure over 645 real wires, 20 passes | 27.37 to 4.90 ms | 20,000 generated boundary graphs including sparse IDs and seam copies |
| Delaunay insertion | 0.2% to 1.8% lower CPU time in isolated trials | 569 matching frontier summaries and reference link checks |
| Identity export across eight datasets | 11.33 to 9.90 ms | Same reference attributes and unused nodes across 45 parameterized JS comparisons |

An experimental shortcut that skipped final tolerance work during private UV bounding slowed the 11-model cold trial. A station finiteness rewrite and changes to the derivative evaluator also failed to show repeatable end-to-end gains. They were left out.

## Reference checks

The direct public comparison covers hierarchy, units, colors, positions, normals, connectivity, face ranges and unused nodes. The [established reference discrepancies](2026-12-19-step-import-0.0.79.md#reference-comparison) use an independent in-memory construction solely for diagnosis.

| Parameters | Exact with shipped WASM on original bytes | Exact with 0.0.82 |
| --- | ---: | ---: |
| Defaults | 228 / 233 | 233 / 233 |
| Absolute deflection 15, angle 3 | 228 / 233 | 233 / 233 |
| Inch output, relative deflection 0.001, angle 0.65 | 229 / 233 | 233 / 233 |

All 699 public results matched 0.0.82 and the repository reference. A direct field comparison across all 24 folder and parameter combinations identified the same 14 differences. The equivalent reference inputs matched the complete JS output in all 14 cases.

- Explicit oriented face occurrences restore 19, 66 and 529 faces for `filler`, `piston` and `tork`. Shipped WASM reads 11, 38 and 310 from the original files.
- Correct working-unit extrusion limits restore the specified 15.24 mm trim for `socks`. Inch output already agrees.
- Disambiguating the unused end pole of the closed spline in `st203-bapl` leaves the active interval unchanged and resolves the competing seam projections.

All 466 cards rendered across the eight pages. The 228 matching pairs had identical pixels and metadata. One extra pair, `socks`, had identical pixels despite a difference in the result. Comparing 0.0.83 with 0.0.82 showed no changes to any frame, camera, color or geometry totals. All 37 calibrated views matched the previous build. Scrolling, dragging each viewport and resizing also passed.

### Limit on the wire comparison

A code review also identified a pre-existing difference in the singularity check for a surface of revolution with a circular basis. The wire degeneracy check asks the adaptor for its resolution at the current precision. The JS implementation scales the resolution at unit tolerance. For circles those expressions can differ. The early rejection uses the same threshold as the original JS test. No changed output was observed, and no reference trace demonstrated a wrong edge decision in these inputs. The general circular case remains unverified.

### Wider fixture set

Across [2,791 historical fixtures](evidence/README.md#archived-recovery-inputs) at the same three settings, the 8,371 completed mesh hashes matched 0.0.82. Both engines timed out on the inch runs of `Gn096.stp` and `N114.stp`. The shipped WASM build threw on another 27 inputs. Of the 8,344 comparable cases, 7,505 matched WASM and 839 had pre-existing differences. These checks cover mesh hashes, a narrower comparison than the full public results above.

### Test suites

| Command | Passed | Failed | Skipped | TODO |
| --- | ---: | ---: | ---: | ---: |
| `npm run test:src` | 6,812 | 0 | 11 | 3 |
| `npm test` | 6,840 | 0 | 12 | 3 |

## Measuring the generated scenes

With a copy of the previous release containing its `src/` directory, run `npm run bench:bundle -- root-c82 --source /path/to/0.0.82`. Build the current bundle with `npm run build:src` and serve the checkout with `npm run bench:browser`. Use the generated `step-scenes` gallery in the [current manifest](../../test/testfiles/models-manifest.json). The tables above retain the original eight groups.

```sh
for order in root-c82,dist,wasm dist,wasm,root-c82 wasm,root-c82,dist
do
    npm run bench:headless -- cold "engines=$order&folders=step-scenes&rounds=1"
done
```

The [cold worker](../../tools/browser-bench/cold-worker.js) fetches the same STEP file before starting its clock. A new worker loads each engine and calls `ReadStepFile` with fresh bytes and default parameters. Cold time measures from engine loading through the first completed import. The immediate second import is timed separately. Cold medians use the combined duration in each round, so adding the independently calculated load and first-read medians may give a different result. Starting the worker, fetching the model and drawing it are outside this timing.

The full comparison uses three fresh browser launches per folder with each engine in each position once. The additional historical check used the 42 positive cold gaps in the [0.0.82 report](evidence/README.md#2026-12-19-082-cold-csv), sorted by descending gap. It ran the same worker serially for all three engines on each model before advancing to the next model. Six rounds used all six engine permutations for every model. The starting model advanced by five entries per round. Each engine started twice, ran second twice and finished last twice. The reported medians come from those six samples per engine. Wins per round are counted before rounding to tenths of a millisecond.

For the historical display timings, both engines ran concurrently for three rounds. The measurements included resource loading, worker startup, queueing and drawing. See [performance tooling](../performance-tooling.md) for the public digest and reference corpus commands.
