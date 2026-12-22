# STEP gallery performance and geometry in 0.0.79

This comparison uses the uncommitted 0.0.78 checkout at the start of the work as its control. It includes all 233 models on the eight local STEP galleries. The baseline bridge, shipped WASM binary, model bytes, import parameters, camera controls and lighting are unchanged.

## Measurements

### Gallery display

The two engines run concurrently. Times start at navigation. First display is the first row's model copied to the visible canvas. Completion is the second animation callback after the last card on that side became ready. The viewer draws offscreen models when they scroll into view. Neither milestone is a GPU fence.

Each original URL ran three times per build in new 1280 × 900 Chrome contexts at device scale 1. The build order alternated by folder and round. The control used the saved initial bundle and display code. The candidate used the updated versions. The trial checked HTTP content hashes at both ends, actual worker counts, file order, ready states and row comparison results. Screenshots, scrolling and pixel reads ran separately. Times below are folder medians. A total adds the eight folder medians.

The measurements used headless Chrome 159.0.8154.108 on a macOS ARM64 computer with 16 logical processors. The old gallery used two JavaScript workers and one WASM worker. Both new pools reached four workers on seven pages and three on AP203 with PMI. Test queues were suspended during timing. A test already running finished during the first round. This is a local measurement and small differences can vary between runs.

All times are in milliseconds. “Both” takes the slower side on each navigation before computing the median. [All 48 page loads](evidence/README.md#2026-12-19-079-navigation-csv)

| Folder | First JS before | First JS now | First WASM now | Last JS before | Last JS now | Last WASM now | Both before | Both now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 455.6 | 416.3 | 410.8 | 2928.4 | 2537.0 | 2603.7 | 6378.3 | 2603.7 |
| steptools-ap203 | 385.1 | 398.2 | 403.9 | 7554.6 | 4965.4 | 5002.6 | 14659.9 | 5002.6 |
| Retired group B | 375.4 | 370.0 | 407.3 | 1043.2 | 920.7 | 825.9 | 1463.7 | 920.7 |
| Retired group S | 389.0 | 322.2 | 327.4 | 926.6 | 758.8 | 675.5 | 1249.1 | 758.8 |
| Retired group M | 379.4 | 341.4 | 362.6 | 966.7 | 810.2 | 694.5 | 1268.0 | 810.2 |
| nist-pmi-ap203-geometry-only | 440.2 | 461.1 | 499.4 | 1695.4 | 1443.2 | 1193.2 | 2578.8 | 1443.2 |
| nist-pmi-ap203-with-pmi | 478.5 | 477.6 | 601.5 | 1199.8 | 1132.1 | 1115.5 | 2133.2 | 1132.1 |
| nist-pmi-ap242-with-pmi | 405.6 | 441.5 | 480.5 | 2608.3 | 2038.7 | 2272.1 | 6217.5 | 2272.1 |
| Sum | 3308.8 | 3228.3 | 3493.4 | 18923.0 | 14606.1 | 14383.0 | 35948.5 | 14943.4 |

SRC completed all eight folders sooner than the previous build. Its summed completion time fell 22.8% and finished 1.6% behind WASM. The first SRC model appeared at least as early as WASM on seven pages. The largest remaining completion gap was 250 ms on AP203 geometry only. The summed time until both columns were ready fell 58.4%. Much of the gain for both columns comes from removing the single-worker WASM queue.

There is a cost to loading more models at once. The sum of the eight median per-page import totals rose from 31.30 to 38.38 seconds for SRC and from 32.99 to 36.75 seconds for WASM. New workers pay their own runtime warm-up and can compete for CPU. This is why individual cold cards can show a higher import time even when the page finishes sooner.

### Isolated STEP import

The single-worker test used a fresh worker per engine and round. It warmed up once per model, timed the next import and reversed engine order in the second round. The starting bundle matched the saved 0.0.78 distribution byte for byte. The benchmark excludes file transfer, engine setup, scene construction and drawing. The table adds per-model medians. Folder sums and win counts use the [reported 0.1 ms values](evidence/README.md#2026-12-19-079-warm-csv). The benchmark computes the grand totals before rounding.

| Folder | Models | JS before ms | JS now ms | WASM ms | JS no slower than WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 34 | 3765.8 | 3718.0 | 5301.9 | 28 |
| steptools-ap203 | 54 | 11097.1 | 10966.3 | 13202.4 | 42 |
| Retired group B | 74 | 557.6 | 554.8 | 669.8 | 63 |
| Retired group S | 30 | 490.6 | 502.7 | 612.8 | 25 |
| Retired group M | 9 | 639.7 | 672.9 | 703.7 | 7 |
| nist-pmi-ap203-geometry-only | 11 | 1681.3 | 1709.3 | 1876.8 | 7 |
| nist-pmi-ap203-with-pmi | 5 | 1007.3 | 985.4 | 1459.1 | 5 |
| nist-pmi-ap242-with-pmi | 16 | 3034.4 | 3038.7 | 5264.4 | 15 |
| Total | 233 | 22273.8 | 22147.2 | 29091.7 | 192 |

Warmed imports took 23.9% less time than WASM in aggregate. The change from 0.0.78 was only 0.57%, too small to infer a reliable overall library gain from two rounds. On the 228 models with a correct WASM reference, 190 were as fast or faster at the reported precision. These 228 totaled 19.27 seconds for SRC and 26.43 seconds for WASM. The biggest individual gaps included tork and piston, where WASM omits faces, and unterlaf, where the complete results agree.

### Timing checks on individual models

The concurrent corpus run flagged `nist_ctc_05_asme1_rd.stp` in inches at 1,066 ms versus 243 ms for the initial build. Six isolated rounds with three timed repeats showed 353.4 versus 341.8 ms in Node. Chrome measured 151.0 ms for the new version, 154.6 and 156.4 ms for two identical builds of the initial version, and 163.6 ms for WASM. The large slowdown did not repeat.

Six default-parameter models with slower measurements in the two-round run received a second check. Four fresh rounds alternated engine order. Each model had one warm-up and two timed imports in each worker. The existing bench takes the upper middle time within a worker, then the median across rounds. The two initial bundles were byte-identical. Their differences give a practical indication of timing variability.

| Model | Initial ms | New ms | Identical initial build ms | WASM ms |
| --- | ---: | ---: | ---: | ---: |
| turbine.stp | 679.4 | 682.9 | 694.4 | 1365.6 |
| SMD-1004S.step | 283.3 | 275.6 | 283.5 | 274.4 |
| M8 | 322.2 | 322.0 | 287.3 | 325.1 |
| socks.stp | 494.8 | 484.3 | 485.3 | 603.1 |
| nist_ctc_04_asme1_rd.stp | 330.2 | 280.4 | 285.0 | 314.4 |
| unterlaf.stp | 375.8 | 383.7 | 398.4 | 327.4 |
| TOTAL | 2485.6 | 2428.8 | 2433.9 | 3210.0 |

The six models together were within 0.3% of the faster initial control. The largest remaining gap on an equal result was unterlaf at 383.7 ms compared with 327.4 ms for WASM. The original two-round measurements remain in the full table above.

### Checks on individual operations

Isolated Chrome trials helped select the changes. Their workloads overlap and their gains cannot be added.

| Operation | Previous ms | Candidate ms | Scope |
| --- | ---: | ---: | --- |
| STEP parsing | 141.5 | 98.6 | Seven large STEP files, 16 paired rounds |
| STEP parsing and linking | 181.7 | 143.2 | Same input and rounds |
| Point evaluation | 47.9 | 42.1 | Twenty synthetic splines of degrees 1, 2, 3, 5 and 8 with and without weights and periodicity. An unchanged control took 47.6 ms. |
| Circle selection replay | 78.7 | 72.4 | Recorded meshing events. An unchanged control took 78.2 ms. |

The parser also preserved all parsed documents for 233 gallery and 2,791 corpus files. Separate differential checks found no differences on 40,000 strict and recovery cases or 100,000 numeric spellings. Additional torus projection and wire subdivision experiments showed inconsistent Chrome results and were left out.

## What changed

- The STEP scanner passes consecutive complete records to the parser directly. It validates full label and identifier spellings and scans numeric lists into independent rows. Short decimal conversions use exactly representable significands and powers of ten. Longer spellings retain full-string conversion. Mixed arguments, malformed input, comments and recovery retain the ordinary scanner's diagnostics. Reference references include STEP lexical grammar, STEP parameter grammar, STEP number parsing, 2D coordinate reading and 3D coordinate reading.
- B-spline evaluation setup selects a window of expanded knots. The JS point evaluation evaluator reads that window in place and returns the first reduced pole, dividing each Cartesian component by the final weight for a rational curve. The sequence of blends, one-sided spans and periodic wrapping follows B-spline evaluation and B-spline curve point evaluation.
- Edge discretization shares a physical edge's parameters across incident faces. A private ellipse walk can now reuse its tangential deflection sampling result for the same placement, interval, units, tolerances and refinement settings. Each owner receives its own array. Second-order ellipse evaluation gives identical local and identity-placed derivatives. The reference trace matched at all 146 probes in both orientations combined.
- Stored B-spline pcurves retain the edge range alignment transfer and pcurve validation measurement for unchanged input. Changes to trims, support, edge, units or precision invalidate the record. A trial replacement still uses the current owner's projection hints. Fresh private projected line construction and 2D B-spline interpolation results can copy their known numeric arrays directly. The ordinary descriptor-preserving copier remains available to other producers. The two paths produced identical records on 2,818 observed projections.
- A reference C++ line fitting probe exposed a periodic cache error. Either interior station could match a previous endpoint. The old scoped JS cache missed the dependency and returned U coordinates 0.1 and 0.9 where reference returned 4.1 and 4.9. The corrected lookup checks both interior stations in the same order as the reference before adjusting for periodicity. The regression test also covers the uncached case.
- Circumcircle index selection uses the inclusive integer ranges of grid cell insertion order. Safe packed cell addresses avoid repeated checks in the inner loop. Overflow and custom diagnostic maps retain ordinary keys. All 66,693 ordered selections in the replay check stayed unchanged.
- The gallery reserves two logical processors where possible and shares the remainder equally. Each side starts up to two workers and can grow to four while more than a full wave waits. This starts the first row alongside a large file on multi-worker systems and bounds the number of independent engine heaps. The isolated timing link still uses one worker per side. Both cards always import independently. The renderer skips a screen copy only when the rendered frame objects, their paint order, their physical bounds and display resolution are unchanged.

## Reference comparison

The full public result digest includes hierarchy, attributes, positions, normals, connectivity, face spans, unused nodes and colors. The three settings are default parameters, absolute deflection 15 with angle 3, and inch output with relative deflection 0.001 and angle 0.65. All hashes are computed on the original input bytes.

All 699 imports produced the same full public result as both the initial build and the repository reference. Direct comparison with the shipped WASM build gave 685 exact matches. All 14 remaining results matched reference output on the equivalent STEP constructions below. [Public result hashes and exception checks](evidence/README.md#2026-12-19-079-public-results-csv)

| Parameters | Exactly equal to WASM | Exactly equal to starting JS |
| --- | ---: | ---: |
| Defaults | 228 / 233 | 233 / 233 |
| Absolute 15, angle 3 | 228 / 233 | 233 / 233 |
| Inch output, ratio 0.001, angle 0.65 | 229 / 233 | 233 / 233 |

A second direct run of `tools/audit-gallery-reference-parity.mjs` with `exactResult` completed all 24 folder and parameter combinations. All imports succeeded. WASM logged an unresolved-reference warning on `nist_stc_10_asme1_ap242-e2.stp` for each setting. Its returned result matched SRC each time.

The broader mesh check covered [2,791 historical test files](evidence/README.md#archived-recovery-inputs) at all three settings. All 8,373 position, normal and index hashes or timeout statuses stayed identical between the two JavaScript builds. This check treats negative and positive zero alike. WASM threw on 27 cases. Both engines timed out after 60 seconds on the inch settings of Gn096 and N114. Of 8,344 comparable cases, 7,505 matched WASM and 839 still differ outside the requested gallery acceptance check. The wider check establishes regression coverage. Full parity for arbitrary STEP files remains open.

The five STEP Tools exceptions have separate reference checks. In-memory equivalents isolate the interpretation of each construct. They are used only for diagnosis.

| Models | Reference discrepancy and independent check |
| --- | --- |
| filler, piston, tork | STEP shell transfer skips oriented face uses. Making each occurrence explicit with its face and bound orientations restored gives the same complete result as SRC. The authored face counts are 19, 66 and 529. Shipped WASM produced 11, 38 and 310. |
| socks | The normalized extrusion axis in STEP geometry conversion leaves the trim distance in the wrong units. Expressing the limits in working units preserves 0.6 inches, or 15.24 mm. Original inch output already agrees. |
| st203-bapl | The closed spline end projections compete within model precision at the seam in STEP edge transfer and 3D edge parameter adjustment. Disambiguating the unused end pole strictly outside the active trimmed basis support leaves the used interval unchanged and restores agreement. |

### Browser frames

The browser audit scrolled through every row. Each pair used the same path and default parameters with caching off. All 466 cards loaded, with no blank frames or failed requests. All 228 pairs with a correct reference matched in camera settings, metadata, colors, model pixels and the displayed pixels. The two socks frames also looked identical at the default view despite the incorrect WASM depth. This illustrates why visual comparisons alone cannot establish geometric equality.

Against the initial build, all 466 model frames and all 466 displayed crops were pixel-identical. All 37 calibrated source views and reference images also retained their hashes. A separate interaction check rotated each camera, scrolled the viewport, resized and restored it. [Per-model frame hashes](evidence/README.md#2026-12-19-079-frames-csv) · [Archived gallery comparison](evidence/README.md#2026-12-19-079-retired-gallery-png) · [Orbit check](evidence/2026-12-19-079-orbit.png)

The screenshots come from the visual check, which includes pixel reads. Use the separate navigation trials for performance.

## Verification and reproduction

The [browser procedure](../browser-benchmarking.md) and [reference comparison tools](../performance-tooling.md) describe versioned bundles, timings and digest formats. Use a copy of the starting source for the control bundle. Current measurements use the generated STEP scenes. Historical results cover the original eight groups.

Build the current bundle and start the benchmark server.

```bash
npm run build:src
npm run bench:browser
```

In a second terminal, prepare the control and run the measurements.

```bash
npm run bench:bundle -- dec19-base --source /path/to/initial-copy
npm run bench:headless -- bench 'engines=dec19-base,dist,wasm&folders=step-scenes&rounds=2&warm=1&runs=1'
node tools/audit-gallery-reference-parity.mjs --folder step-scenes --exact-result --output /tmp/reference-step-scenes.json
npm run perf:digest -- compute --out /tmp/gallery-digests.json
npm run perf:digest -- compare tools/perf/reference-digests.json /tmp/gallery-digests.json
npm run perf:reference -- compute wasm --out /tmp/reference-wasm.json
npm run perf:reference -- compute /path/to/initial-copy --out /tmp/reference-before.json
npm run perf:reference -- compute . --out /tmp/reference-after.json
npm run perf:reference -- report /tmp/reference-wasm.json /tmp/reference-before.json /tmp/reference-after.json --list
npm run test:src
npm test
```

The consolidated suite passed 6,780 tests with 12 skipped and 3 TODO. The first SRC run flagged one 1,002-line module. Moving its shared snapshot callback contract to the feature's types module brought it to 998 lines. Rebuilding produced byte-identical JavaScript for the measured browser code and regenerated the source cache identity. The fresh SRC run, including the latest projection tests, passed 6,753 tests with 11 skipped and 3 TODO. Both successful runs had zero failures.

All 233 gallery inputs and 2,791 corpus files retained their checksums. The reference WASM and glue, the reference digests and the model manifest also retained their checksums.
