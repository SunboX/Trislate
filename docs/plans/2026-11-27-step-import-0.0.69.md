# STEP import performance in 0.0.69

Across 233 models, 0.0.69 reduced summed warm import time by 0.51% over 0.0.68. Fresh gallery loading was effectively unchanged at 30.803 versus 30.819 seconds. SRC finished rendering ahead of the shipping WebAssembly in seven of the eight galleries on this host. The remaining gallery was group M.

Both engines used the same STEP bytes, units, linear deflection and angular deflection for each comparison. The previous JS version is commit `a3a05255`. [0.0.68 measurements](2026-11-27-step-import-performance.md)

## Warm imports in Chrome

Chrome 158.0.8127.38 loaded the 233 models using separate gallery workers for 0.0.68, 0.0.69 and shipping WASM. Each model had one untimed import per engine. Three subsequent reads bypassed the result cache and rotated engine order. The table sums each model’s median import time. The timer covers the importer itself.

| Gallery | Models | 0.0.68 (s) | 0.0.69 (s) | WASM (s) |
| --- | ---: | ---: | ---: | ---: |
| PCB components | 34 | 7.165 | 7.057 | 5.981 |
| STEP Tools AP203 | 54 | 22.153 | 22.017 | 14.426 |
| Retired group B | 74 | 1.613 | 1.613 | 1.125 |
| Retired group S | 30 | 1.355 | 1.363 | 0.932 |
| Retired group M | 9 | 1.575 | 1.497 | 0.825 |
| NIST AP203 geometry only | 11 | 3.409 | 3.365 | 2.145 |
| NIST AP203 with PMI | 5 | 1.952 | 1.996 | 1.639 |
| NIST AP242 with PMI | 16 | 6.228 | 6.310 | 5.722 |
| **Total** | **233** | **45.450** | **45.218** | **32.795** |

Summing each timed round separately, 0.0.69 finished sooner in two of three rounds. Its median improved on 116 of 233 models. The largest reduction was on `rear.stp` (3,553.0 → 3,475.6 ms) and the largest increase was on `turbine.stp` (1,094.2 → 1,158.2 ms). Warm totals rose on group S, NIST AP203 with PMI and NIST AP242 with PMI.

The updated JS importer took 1.38 times the summed WASM time. It matched or beat WASM on 50 models, compared with 48 for 0.0.68. Across the 228 models with matching complete reference results at default settings, warm times summed to 39.367 s on 0.0.68, 39.212 s on 0.0.69 and 29.981 s on WASM. Across all 233 models, the sums of median round-trip times, including fetching, packing and worker messaging, were 46.163, 45.908 and 33.625 s respectively. [All per-model trials](evidence/README.md#2026-11-27-069-gallery-worker-timings-csv)

Two initial model medians rose by more than both 5% and 10 ms. Each model was repeated in eight independent worker pairs, with four warm-ups and seven timed reads per worker and balanced engine order. The initial increases did not recur consistently. Each pair returned the same complete geometry from both builds. [All follow-up reads](evidence/2026-11-27-069-model-worker-repeats.csv)

| Model | Initial 0.0.68 → 0.0.69 (ms) | Repeat 0.0.68 → 0.0.69 (ms) | Median paired difference (ms) | Reads faster on 0.0.69 | Worker-pair medians faster on 0.0.69 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `turbine.stp` | 1,094.2 → 1,158.2 | 1,080.65 → 1,052.70 | −4.10 | 29/56 | 6/8 |
| `vaccase_asm_solid.stp` | 320.2 → 345.1 | 309.60 → 313.50 | 0.00 | 28/56 | 4/8 |

Eight independent pairs of Chrome workers repeated the NIST CTC 05 AP242 import. Each worker used four warm-ups and seven timed reads with the result cache bypassed. Across the 56 paired measurements, the medians were 275.55 ms for 0.0.68 and 273.75 ms for 0.0.69. The median paired difference was −0.85 ms. The updated reader finished sooner in 31 of 56 reads and four of eight worker-pair medians. [All paired NIST imports](evidence/2026-11-27-069-nist-worker-repeats.csv)

### Effect of parser allocation on NIST CTC 05 AP242

Both shipping versions already allocate numeric STEP lists and reference lists at distinct sites. To isolate that choice, a second experiment paired the shipping 0.0.69 parser with a control that allocates both list types at the same site. The shared 0.0.69 geometry module, model bytes and import parameters were identical across engines. Each of eight fresh worker pairs ran four warm-ups and seven timed reads, balancing execution order.

Median import time was 288.25 ms with the shared allocation and 267.00 ms with separate allocations, a 7.37% reduction. The median paired difference was −17.15 ms. The separate allocations finished sooner in 40 of 56 timed pairs and in all eight worker-pair medians. All 176 returned worker results, including warm-ups, had the same digest. [Per-read parser comparison](evidence/2026-11-27-069-parser-allocation-ctc05.csv)

## Fresh gallery loads

Each URL opened in a fresh browser context with the gallery’s ordinary scheduler, which used two SRC workers and one WASM worker on this host. The builds alternated order over three rounds, for 48 navigations. Time is measured from navigation until two animation frames after that engine’s last card became ready. It includes startup, model fetching, queueing and viewer setup, and gives the visible cards an opportunity to draw.

| Gallery | 0.0.68 JS (s) | 0.0.69 JS (s) | WASM on the 0.0.69 page (s) |
| --- | ---: | ---: | ---: |
| PCB components | 4.575 | 4.561 | 6.556 |
| STEP Tools AP203 | 13.642 | 13.716 | 15.383 |
| Retired group B | 1.274 | 1.257 | 1.391 |
| Retired group S | 1.124 | 1.123 | 1.216 |
| Retired group M | 1.458 | 1.395 | 1.312 |
| NIST AP203 geometry only | 2.674 | 2.644 | 2.694 |
| NIST AP203 with PMI | 1.692 | 1.786 | 2.302 |
| NIST AP242 with PMI | 4.275 | 4.343 | 6.442 |
| **Eight-gallery round** | **30.819** | **30.803** | **37.279** |

The median time for a complete eight-gallery round fell 0.05%. Gallery rows show individual medians, while the total uses each complete round. 0.0.69 took longer than 0.0.68 on STEP Tools AP203, NIST AP203 with PMI and NIST AP242 with PMI. Both JS versions finished ahead of WASM in seven of eight galleries. On group M, WASM finished in 1.312 s and 0.0.69 took 1.395 s. For the first listed card, the eight-gallery round totals were 3.655 s for 0.0.68 and 3.667 s for 0.0.69. [All 48 navigations, including both engines](evidence/README.md#2026-11-27-069-gallery-navigation-csv)

## Changes to the importer

- **Surfaces of revolution.** The importer reduces the angle once for sine and cosine. It constructs the translation in the order used by rotation construction and applies one transform to all poles of a constant-U meridian. In a replay of 112,000 point rotations per round, median time fell from 34.41 to 9.61 ms. Reference point evaluation, first derivative, second derivative and grid probes cover translated and oblique axes, seam angles and signed zero.
- **Surface extrema.** Surface distance minimization decides whether a face supplies a minimum using its own selected owner and previously visited neighbors. The JS grid can record that decision during the face pass. When opposite U edges select the ends of the same V edge, its squared chord is already available from the original grid. In two 44 × 44 synthetic grids with 300 targets per round, the two changes together reduced median seed-search time from 13.16 to 11.61 ms and from 14.52 to 12.92 ms. The evaluator retained the reference order of surface probes.
- **Spline evaluation.** The cubic polynomial used by the B-spline adaptor now evaluates each component in a scalar, following the descending multiply/add order in the polynomial value evaluation. All 667,699 captured point evaluations matched the previous evaluator, and 51,576 grid points matched the compiled reference probe. Replay medians fell from 147 to 135 ms on rear and from 14 to 13 ms on ESP_12.
- **Delaunay cavity edges.** A small histogram enumerates the first reference hash map's buckets in order, newest surviving link first within each bucket. Larger maps still follow reference rehashing. Across 92,322 recorded insertion cavities the median replay time fell from 92.20 to 72.35 ms, with identical ordered edges.
- **Circumcircles.** The triangulator stores the numerical circle coefficients in blocks of 64 elements, reducing each allocation from 32 KiB to 2 KiB. A sparse integer index addresses occupied cells. The mutable diagnostic records keep their original binding order and remain available to observers during a bind. Replaying captured operations against the 0.0.68 selector took 12.49 → 12.35 ms on M9, 15.49 → 14.88 ms on NIST CTC 05 AP242 and 482.06 → 465.27 ms on Jack. These are medians of seven timed passes after three warm-ups. Every query returned the same ordered triangle IDs, including all 887,835 on Jack.
- **Exact cache keys.** The encoder writes adjacent binary64 values into the output string together. It retains each number's tag, signed zero, sparse slots, property order and rejection of unsafe inputs. All 2,498 captured keys matched the earlier encoding. Replay medians fell from 8.68 to 7.19 ms on M8, 15.48 to 12.82 ms on nasty_cheese and 20.32 to 16.54 ms on LQFP64.

An independent selector check ran M9, NIST CTC 05 AP242 and Jack through the public importer at gallery defaults, at 15 mm absolute deflection and 3 radians, and at an inch-output bounding-box deflection ratio of 0.001 and 0.65 radians. All nine complete results matched the shipping WASM. Another 24 focused tests passed on the final circle implementation, covering cell indexing, binding, deletion, cloning and inspection.

## Experiments excluded from the release

Sharing the assembly representation, style and unit indexes reduced the number of full-model record scans from 14 to five. It sped up that stage in isolation. Independent Chrome workers nevertheless took longer to import the complete NIST CTC 05 AP242 file. Across eight pairs with four warm-ups and seven measurements per worker, the combined trial took 285.85 ms versus 270.05 ms on 0.0.68. Every worker-pair median regressed. In a separate six-build trial, removing the assembly edits restored the earlier timing. A further five-worker-set trial added the graph, style and unit optimizations independently. Their median paired differences versus the original assembly traversal were +0.35, +0.45 and +1.90 ms respectively. The public parser continued to allocate all 8,155 coordinate lists with double elements. [Individual timed imports](evidence/2026-11-27-069-nist-assembly-trials.csv)

A separate compact bundle initialized about 7 ms sooner in cold workers. Minification changed an exported class's observable name even with identifier-name preservation enabled. The release uses the existing bundle settings.

## Rendering and camera checks

Chrome rendered all 466 gallery cards across 233 models. For every model, both the 560 × 420 frame and the displayed viewport matched the corresponding side in 0.0.68, and the cameras kept the same settings. Comparing SRC directly with WASM, 229 frame pairs and 229 displayed viewport pairs had identical pixels. Camera settings matched in 231 pairs. All remaining differences belonged to the five documented STEP Tools reference cases. Chrome recorded zero blank views, page errors or failed requests. [Per-model camera comparisons and pixel digests](evidence/README.md#2026-11-27-069-gallery-rendering-csv)

The five models were also checked at 37 calibrated poses, with nine for `st203-bapl` and seven apiece for `filler`, `piston`, `socks` and `tork`. Every SRC render and every reference image had the same pixel digest as its corresponding 0.0.68 view. The browser reported zero errors in these pose checks.

## Complete geometry results

All 801 complete public results from 0.0.69 matched 0.0.68 across the eight galleries. The comparison includes property order, signed zero, positions, normals, triangle connectivity, face ranges, hierarchy and colors. 781 of those results also matched the shipping WASM exactly.

| Settings | Exact to 0.0.68 | Exact to WASM |
| --- | ---: | ---: |
| Gallery defaults | 233/233 | 228/233 |
| Millimeters, absolute linear deflection 15, angle 3 radians | 233/233 | 228/233 |
| Inches, bounding-box deflection ratio 0.001, angle 0.65 radians | 233/233 | 229/233 |
| Additional centimeter, meter and foot settings with relative and absolute deflections | 102/102 | 96/102 |

The 20 differences from WASM occurred on the same five STEP Tools models. The source and reference evidence for `filler`, `piston`, `socks`, `st203-bapl` and `tork` is recorded in the earlier geometry investigation. [Oriented face references](2026-11-19-oriented-step-face-references.md) · [Extrusion length and construction wires](2026-11-19-step-extrusion-and-wire-reference.md) · [Closed spline trims](2026-11-19-step-wireframe-reference-views.md)

The shared JavaScript module tested here has SHA-256 `c7df7ae3b78cfaadeab0ba6be34c324ef71f8c6b9a3e26f95eebaefc52d39515`. The shipping geometry kernel module has SHA-256 `e43c3ceb749c2e848d76f0b69cf23d43816ae56c73e1c645cf747fac6d70d6bf`. The complete 801-row result receipt has SHA-256 `2ff4953b9cc62862f601a9695391b3e12e3e905c6a96a9103774a0c1b1bbf83d`.

## Test suites

`npm run test:src` passed 5,429 tests, with 11 skipped and three TODOs. The consolidated `npm test` passed 5,457 tests, with 12 skipped and three TODOs. Both suites finished with zero failures and zero cancellations.
