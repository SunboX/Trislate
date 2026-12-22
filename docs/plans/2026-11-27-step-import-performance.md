# STEP reader and worker performance in 0.0.68

The comparison uses the local 0.0.67 build from the [previous measurements](2026-11-26-step-import-performance.md) and the same shipping WebAssembly. All eight comparison galleries use their original model bytes and settings.

## Warm browser imports

Chrome ran each model in independent workers for 0.0.67, 0.0.68 and WASM. Each worker had one untimed warm-up, with caching disabled. The three recorded imports rotated engine order. The table sums the per-model medians.

| Gallery | Models | 0.0.67 (s) | 0.0.68 (s) | WASM (s) |
| --- | ---: | ---: | ---: | ---: |
| PCB components | 34 | 7.214 | 7.153 | 5.912 |
| STEP Tools AP203 | 54 | 22.456 | 22.104 | 14.489 |
| Retired group B | 74 | 1.614 | 1.604 | 1.125 |
| Retired group S | 30 | 1.347 | 1.327 | 0.926 |
| Retired group M | 9 | 1.589 | 1.539 | 0.830 |
| NIST AP203 geometry only | 11 | 3.451 | 3.380 | 2.156 |
| NIST AP203 with PMI | 5 | 1.992 | 2.000 | 1.644 |
| NIST AP242 with PMI | 16 | 6.256 | 6.202 | 5.749 |
| **Total** | **233** | **45.918** | **45.309** | **32.831** |

Summed import time fell 1.33%. Each of the three rounds also finished sooner in aggregate. Of the 233 medians, 48 met or beat WASM (47 on 0.0.67 in this run). On the 228 models with matching complete reference output, import times summed to 39.788 s, 39.251 s and 29.983 s respectively.

Timing from the worker request until the packed result reached the caller includes fetching, packing and messaging. The sums of those medians were 46.650 s on 0.0.67, 45.999 s on 0.0.68 and 33.661 s on WASM. [Per-model measurements for all three rounds](evidence/README.md#2026-11-27-gallery-worker-timings-csv)

On `nist_ctc_05_asme1_ap242-e1.stp`, the initial reader used one array allocation for numeric and reference lists. V8 inspection showed object elements in all 8,155 coordinate arrays. Separate allocation sites restored double elements in all 8,155 arrays. Eight independent Chrome worker sets ran four warm-ups and nine timed imports per build. Median import time was 278.3 ms on 0.0.67, 290.3 ms with the shared allocation and 271.4 ms on the final 0.0.68. The median paired difference between final 0.0.68 and 0.0.67 was −8.7 ms. All three builds returned identical geometry. [Individual worker trials](evidence/2026-11-27-nist-worker-repeats.csv)

## Fresh gallery loads

Chrome opened each gallery in a new context and used its ordinary scheduler, which ran two SRC workers and one WASM worker on this machine. The builds alternated order over three rounds (48 navigations). Timing ends two animation frames after the last card is ready. This includes fetching, worker startup, queueing, viewer setup and an opportunity to draw the visible viewport.

| Gallery | 0.0.67 JS (s) | 0.0.68 JS (s) | WASM on 0.0.68 page (s) |
| --- | ---: | ---: | ---: |
| PCB components | 4.606 | 4.580 | 6.518 |
| STEP Tools AP203 | 13.834 | 13.575 | 15.291 |
| Retired group B | 1.363 | 1.230 | 1.381 |
| Retired group S | 1.194 | 1.225 | 1.308 |
| Retired group M | 1.391 | 1.491 | 1.341 |
| NIST AP203 geometry only | 2.919 | 2.772 | 2.706 |
| NIST AP203 with PMI | 1.740 | 1.703 | 2.203 |
| NIST AP242 with PMI | 4.253 | 4.192 | 6.376 |

The median of the three eight-gallery totals fell 2.26%, from 31.499 s on 0.0.67 to 30.788 s on 0.0.68. WASM took 36.989 s on the updated pages. SRC finished ahead of WASM in six of eight galleries in both builds. WASM remained faster on group M and NIST AP203 geometry only. The eight-gallery first-listed card totals were 3.686 and 3.473 s respectively. The totals use complete rounds, so adding the individual gallery medians gives a slightly different number. [All 48 navigations](evidence/README.md#2026-11-27-gallery-navigation-csv)

## Parsing

The STEP scanner decodes a Part 21 entity label while scanning its decimal digits. Homogeneous numeric and reference lists in argument positions have separate array allocations. V8 can keep coordinate, knot and weight arrays in numeric storage through linking and meshing. The public tokenizer retains lexical spelling and offsets. Long labels use the previous decimal conversion to preserve rounding. Mixed lists, comments and malformed lists still pass through the regular grammar and recovery path.

The original and final parsers agreed on the full parsed records and diagnostics for 2,904 strict and recovery cases. The reference reader and updated JS reader also returned identical complete geometry for three encodings of a cube, including padded labels and comments between references.

## Worker transfer

The worker validates ordinary indices in one pass and copies them into independently owned unsigned buffers. For typed input, the element type determines when a bulk copy is lossless. Signed indices, negative zero, sparse arrays and unsupported representations retain their ordinary clone behavior. Transferring the worker payload leaves the caller's input buffers attached.

The following medians time payload preparation on four real importer results in Node. Each pair used two warm-ups and eleven alternating timed rounds. Cached results already contain typed buffers. This operation also runs in the WASM comparison worker, after each engine's import timer stops.

| Model | Indices | Ordinary arrays, 0.0.67 → 0.0.68 (ms) | Cached buffers, 0.0.67 → 0.0.68 (ms) |
| --- | ---: | ---: | ---: |
| ESP_12 | 89,238 | 1.088 → 0.534 | 2.292 → 0.163 |
| M9 | 19,668 | 0.197 → 0.082 | 0.481 → 0.017 |
| rear | 259,905 | 3.049 → 1.381 | 7.117 → 0.414 |
| NIST CTC 04 AP203 geometry only | 47,520 | 0.560 → 0.265 | 1.341 → 0.053 |

## Meshing

- **B-spline trim bounds.** The UV bounding box expansion takes the union of the ranges of the healed curves on the surface. Its dedicated JS bounds query now omits a signed-area calculation when reversing a wire leaves that union unchanged. A doubly periodic surface can gain a natural outer boundary, so it still takes the full orientation path. The public and diagnostic paths retain their observable evaluations. The change eliminated 130 bounds-only classifications on ESP_12, 384 on LQFP64 and 103 on rear. Over five alternating warm rounds, the summed bounds stage fell from 276.5 to 218.8 ms. The complete results on all three matched shipping WASM.
- **Delaunay element maps.** The block index and bucket chains of a mesh-element map now refer to the same mutable packed node, following packed integer set. A clone has its own nodes. Replaying 48 recorded reference frontier states 1,200 times fell from 27.6 to 20.2 ms and preserved the reference traversal order at every step. In seven-round complete imports, Jack fell from 3,219 to 3,188 ms, turbine from 1,678 to 1,666 ms, and M9 rose from 241.6 to 244.3 ms with this change alone.
- **Toroidal B-spline edges.** A private, unobserved STEP transfer can reuse a generated curve on a torus when the complete projection inputs agree. Those inputs include the trimmed spline, working scale, precision and ordered endpoint history used by curve projection onto a surface. Each caller receives an independently mutable result. Diagnostic probes retain their original calls. The isolated trial on M9 reduced full interpolations from 660 to 24.

## Browser and geometry verification

Chrome 158.0.8127.38 loaded all eight galleries from both builds. All 466 cards rendered. Across all 233 models, the updated SRC camera, 560 × 420 render and displayed pixels matched the previous SRC build. All 37 calibrated views of the five documented reference discrepancies matched as well. Chrome reported zero page errors and zero failed requests.

At gallery defaults 228 complete SRC results matched WASM and 229 pairs had identical pixels. The five complete-result differences are the previously verified `filler`, `piston`, `socks`, `st203-bapl` and `tork` cases. The calibrated cameras and the reasons to retain their source geometry are recorded in the [0.0.67 report](2026-11-26-step-import-performance.md).

All 801 complete results matched 0.0.67, including property order, signed zeros, positions, normals, indices, hierarchy and colors. All 20 differences from WASM occurred on those same five models.

| Settings | Exact to 0.0.67 | Exact to WASM |
| --- | ---: | ---: |
| Gallery defaults | 233/233 | 228/233 |
| Millimeters, absolute linear deflection 15, angle 3 radians | 233/233 | 228/233 |
| Inches, bounding-box ratio 0.001, angle 0.65 radians | 233/233 | 229/233 |
| Centimeters, meters and feet, relative and absolute deflections | 102/102 | 96/102 |

The measured 0.0.68 shared JS module has SHA-256 `e8671113a9bf6f03c08122238aca362ffb914b31b7cb339da734696ecf8fdbbf`. Its public entry point has SHA-256 `8f99b7592d820670b63b42ac284adb1cf897cc7656b267fab4e498545b2929bf`. The shipping WASM module has SHA-256 `e43c3ceb749c2e848d76f0b69cf23d43816ae56c73e1c645cf747fac6d70d6bf`. Both comparison workers use the updated packing helper, so both persistent-cache revisions were regenerated.

`npm run test:src` passed 5,409 tests, with 11 skipped and three TODOs. The consolidated `npm test` passed 5,437 tests, with 12 skipped and three TODOs. Both suites completed with zero failures and zero cancellations.
