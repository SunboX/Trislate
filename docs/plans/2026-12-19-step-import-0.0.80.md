# Cold STEP imports in 0.0.80

The target is a first import at least as fast as WASM on every model. The comparison includes all 233 models on the eight local STEP galleries. The control is the saved, uncommitted 0.0.79 checkout and its byte-identical browser bundle at the start of this pass. The viewer, worker scheduling, import settings, STEP files, reference binary and reference digests stayed fixed.

## Browser measurements

The new build was 1.5% faster cold than 0.0.79 and 14.2% faster than WASM in aggregate. It matched or beat WASM on 184 models, up from 182. **49 models still missed the target.** In 40 cases the first call itself was slower. In the other nine the first call was at least as fast but engine loading erased the advantage. The JS engine took a combined 1.98 seconds longer to load across the 233 fresh workers.

| Metric | 0.0.79 ms | 0.0.80 ms | WASM ms | Change from 0.0.79 | Change from WASM | 0.0.80 no slower than WASM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Load + first import | 53,892.2 | 53,067.7 | 61,869.4 | −1.5% | −14.2% | 184/233 |
| Load only | 6,238.3 | 6,251.2 | 4,266.9 | +0.2% | +46.5% | 0/233 |
| First import only | 47,642.1 | 46,808.1 | 57,573.3 | −1.8% | −18.7% | 193/233 |
| Immediate repeat | 26,992.1 | 26,462.2 | 34,256.0 | −2.0% | −22.8% | 178/233 |

### Cold results by folder

| Folder | Models | 0.0.79 ms | 0.0.80 ms | WASM ms | vs 0.0.79 | vs WASM | 0.0.79 ≤ WASM | 0.0.80 ≤ WASM | 0.0.80 ≤ 0.0.79 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 34 | 8967.0 | 9088.3 | 10555.6 | +1.4% | -13.9% | 25 | 25 | 18 |
| steptools-ap203 | 54 | 19766.5 | 19471.2 | 21964.5 | -1.5% | -11.4% | 39 | 38 | 40 |
| Retired group B | 74 | 6426.9 | 6312.8 | 8042.6 | -1.8% | -21.5% | 71 | 71 | 65 |
| Retired group S | 30 | 3696.4 | 3633.5 | 3915.6 | -1.7% | -7.2% | 21 | 21 | 26 |
| Retired group M | 9 | 2008.1 | 1950.0 | 1887.1 | -2.9% | +3.3% | 4 | 4 | 8 |
| nist-pmi-ap203-geometry-only | 11 | 4153.0 | 4012.7 | 3950.9 | -3.4% | +1.6% | 5 | 5 | 9 |
| nist-pmi-ap203-with-pmi | 5 | 2209.4 | 2162.9 | 2629.1 | -2.1% | -17.7% | 5 | 5 | 4 |
| nist-pmi-ap242-with-pmi | 16 | 6664.9 | 6436.3 | 8924.0 | -3.4% | -27.9% | 12 | 15 | 15 |
| All models | 233 | 53892.2 | 53067.7 | 61869.4 | -1.5% | -14.2% | 182 | 184 | 185 |
| Default result identical to WASM | 228 | 49666.6 | 48897.7 | 58162.8 | -1.5% | -15.9% | 181 | 183 | 180 |

The biggest cold gap was 486.6 ms on `tork.stp`, which also has a different reference result. On the 228 identical results, 45 were slower cold. The largest of those gaps were 97.5 ms on `nist_ctc_02_asme1_rc.stp`, 85.1 ms on `SMD-1004S.step` and 78.0 ms on `0805.step`.

### Measurement method

The [per-model table](evidence/README.md#2026-12-19-080-cold-csv) gives milliseconds, sorted by the largest remaining cold gap. A positive change means the new build took longer. The table keeps the five inputs with documented WASM geometry problems in the totals and marks their default results as unequal.

The repository cold benchmark runs a fresh worker for every model, engine and round. It fetches the same bytes before starting the clock. It then loads the engine, calls `ReadStepFile(bytes, null)` and immediately repeats the call. The benchmark server sends `Cache-Control: no-store`. No viewer rendering or persistent result cache enters the timings.

The primary metric covers engine loading through the end of the first import. A model's cold time is the median of those combined measurements. The table also gives separate medians for loading, the first call and the second call. Adding the first two separate medians can give a different value. Each folder total sums per-model medians. The win count includes ties at the benchmark's 0.1 ms reporting precision.

Headless Chrome 159.0.8154.108 on macOS ARM64 ran each folder three times. The control, current bundle and WASM each ran first, second and third once per folder. Each run used a new browser and processed engines serially in manifest order. This isolates the library cost from competition between gallery workers. Starting a worker and drawing the result are outside these times. Three samples give limited precision for small differences.

### Timing variation

Background load rose during the measurements. The control's median engine load alone rose from 26.6 to 31.6 ms between two PCB runs. After noticing that shift, I repeated a whole folder once if any engine's slowest round total exceeded its fastest by more than 10%. The same rule applied to all three engines. The reported medians for the affected folders use the entire second set of three runs, regardless of which build was faster. These were the original readings.

| First pass | Largest round spread | 0.0.79 cold ms | 0.0.80 cold ms | WASM cold ms | 0.0.80 no slower than WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 19.7% | 10,021.0 | 8,947.5 | 11,920.3 | 31/34 |
| steptools-ap203 | 11.7% | 20,272.9 | 20,380.4 | 22,549.2 | 38/54 |
| Retired group B | 23.8% | 6,559.4 | 6,329.8 | 8,051.8 | 70/74 |
| All eight before reruns | 23.8% | 55,585.1 | 53,853.1 | 63,828.0 | 189/233 |

On the reruns the largest spreads fell to 3.5% for STEP Tools and 5.1% for group B. PCB Components still varied by 13.3% for WASM, 5.6% for 0.0.80 and 3.5% for the control. Its apparent 1.4% increase from 0.0.79 is smaller than the variation. Across all folders, 174 models met the WASM cold target in all three measured rounds and 34 missed it in every round. The other 25 switched order.

### Independent check of eight models

The five largest cold increases against the JS control and the three largest gaps to WASM received six more fresh-worker rounds in Chrome. The two JS builds alternated order. These medians do not replace the results in the full comparison. Four of the five apparent slowdowns reversed. The fifth was 1.4 ms slower on this check.

| Model | Full comparison change ms | 0.0.79 check ms | 0.0.80 check ms | Check change ms |
| --- | ---: | ---: | ---: | ---: |
| ESP_12.step | +70.7 | 929.3 | 917.9 | -11.4 |
| LQFP64.step | +56.3 | 1394.4 | 1384.1 | -10.3 |
| A14AB4P.step | +14.2 | 392.7 | 389.6 | -3.1 |
| C0805.step | +12.5 | 312.7 | 310.3 | -2.4 |
| C3.5A.step | +9.7 | 138.2 | 139.6 | +1.4 |
| tork.stp | -13.2 | 1438.1 | 1430.4 | -7.7 |
| piston.stp | -5.7 | 368.1 | 361.7 | -6.4 |
| nist_ctc_02_asme1_rc.stp | -16.3 | 852.3 | 822.8 | -29.5 |

## Gallery display

The eight pages ran three times at 1280 × 900 with device scale 1. The display benchmark disabled the result cache and started both engines on the same page. Each value is the median across three navigations. First display is the first model copied to the visible canvas. Completion is the second animation callback after the last card becomes ready. Both clocks start at navigation.

| Folder | SRC first ms | WASM first ms | SRC complete ms | WASM complete ms |
| --- | ---: | ---: | ---: | ---: |
| pcb-components | 456.1 | 450.5 | 2818.4 | 2900.7 |
| steptools-ap203 | 241.5 | 249.2 | 5329.0 | 5498.0 |
| Retired group B | 156.1 | 182.8 | 747.7 | 648.6 |
| Retired group S | 157.0 | 184.1 | 681.3 | 598.0 |
| Retired group M | 192.7 | 216.6 | 731.9 | 615.8 |
| nist-pmi-ap203-geometry-only | 309.3 | 373.8 | 1414.5 | 1214.6 |
| nist-pmi-ap203-with-pmi | 307.2 | 465.7 | 1031.2 | 998.5 |
| nist-pmi-ap242-with-pmi | 272.5 | 332.0 | 2048.4 | 2347.0 |
| Sum | 2092.4 | 2454.7 | 14802.4 | 14821.2 |

SRC displayed the first model sooner on seven pages and completed three pages sooner. The 18.8 ms difference in summed completion time is about 0.13%, too small to claim a reliable lead. Concurrent tasks overlap, so the elapsed page measurements cannot be compared directly to the sum of serial cold imports.

## Library changes

- **STEP transfer.** The private reader copies consecutive numeric rows in one loop while preserving independent raw and linked arrays. Caller-owned and recovery inputs retain recursive processing. Assembly binding and free-root selection share ordered shape records. Unit discovery gathers candidates in one scan, preserving original representation and unit order.
- **Geometry lookup.** A converted descriptor is looked up by identity before comparing transfer wrappers. The 3D curve, surface and 2D curve tables remain separate, as do conversion scopes. The tolerance pass visits edge endpoints in transfer order without flattening every wire and allocating a pair for each edge. Each vertex receives the maximum of its own transferred and retained tolerances.
- **Projection.** The missing pcurve construction stores a curve on the support. UV bounding box expansion reads that curve. The serial reader can reuse a validated cylinder wire after checking its support, ownership, oriented occurrences, ranges, vertex coordinates, scale and precision. A changed input causes a fresh projection. Exposing live geometry to diagnostics invalidates reuse even when an object keeps its identity.
- **Cone and analytic bounds.** A failed normal-distance check can terminate at the first rejecting sample. For an accepted regular cone chord the complete lattice has already been measured in working units. Another precision can reuse the same projection only when the actual maximum distance still passes, with identical geometry, range, units and endpoint choice. Singular and failed checks remain specific to their original precision.
- **Delaunay.** The first boundary point can use the same insertion machinery as later points. An unpublished boundary-only mesh can export its surviving elements directly when each frontier link retains one positive incidence and every surviving interior link has two. These conditions leave no hole for frontier adjustment to repair and no free interior link for cleanup to peel. The reference element IDs and iteration order are preserved. Uncertain cases, fixed links, retained graphs and diagnostic paths still run the full algorithm.
- **Corner precision.** The reference projected line construction and corner lookup use squared linear tolerance. The product `1e-7 * 1e-7` is one binary64 step below the decimal literal `1e-14`. A strict comparison at the boundary selected a different corner in JavaScript. The test compares the projected poles to the diagnostic WASM build below, at and above the threshold.
- **Diagnostics.** With no face trace selector, the sampler skips building and parsing an empty selector list on every input and output event.

## Output verification

All 699 full public results matched both the starting JS and the repository reference. The direct WASM digest comparison matched 685. Defaults and absolute deflection 15 with angle 3 each matched 228 of 233. Inch output with bounding-box ratio 0.001 and angle 0.65 matched 229. These comparisons cover the hierarchy, mesh attributes, face spans, colors, positions, normals, unused nodes and triangle indices.

The remaining 14 comparisons are the [documented STEP Tools differences](2026-12-19-step-import-0.0.79.md#reference-comparison). The original STEP face uses in `filler`, `piston` and `tork`, the extrusion length in `socks`, and the active closed-spline interval in `st203-bapl` remain intact. None of these names enter the library.

All 466 cards were ready in fresh browser contexts. All 228 default pairs with correct WASM output matched in both canvas pixels and metadata. One documented difference, `socks`, also has identical default pixels. The other four default images differ from WASM. The new build matched the starting gallery frames. All 37 fixed-angle SRC renders were unchanged from 0.0.79. The interaction test on `0603.step` verified scrolling, independent orbit with the same drag on each side, resize and restore.

The direct `auditGallery` run compared every field of the engine results in 24 folder and parameter combinations. All imports succeeded. It found the same 14 differences. For those cases the JS digests still match WASM when it reads the [equivalent STEP representations](2026-12-19-step-import-0.0.79.md#reference-comparison) used to isolate the reference defects.

### Wider fixture set

The separate `perf:reference` check used [2,791 historical STEP files](evidence/README.md#archived-recovery-inputs) at the same three settings. Its mesh hashes are a narrower check than the public result comparison above. All 8,371 JS hashes matched the starting build. Both builds and WASM timed out for `Gn096.stp` and `N114.stp` in inches. WASM threw on 27 further inputs. Among the 8,344 comparable cases, 7,505 matched WASM and 839 still differ. The wider set gained and lost no matches. Those differences have not all been diagnosed.

The concurrent fixture check flagged `nist_stc_08_asme1_ap242-e3.stp` in inches at 1,591 ms against a previous 321 ms. Six isolated `perf:pair` rounds with three timed imports per round gave 371.8 ms for the control and 362.8 ms for the candidate. Five browser rounds with one warm-up and two timed imports gave 153.9 ms for the control, 149.2 ms for the candidate and 347.0 ms for WASM. The large slowdown did not reproduce. These warmed timings are separate from the cold comparison.

### Tests

| Command | Passed | Failed | Skipped | TODO |
| --- | ---: | ---: | ---: | ---: |
| `npm run test:src` | 6,773 | 0 | 11 | 3 |
| `npm test` | 6,801 | 0 | 12 | 3 |

Both runs used `CAD_TEST_CONCURRENCY=6`. The consolidated suite includes SRC. The browser timings started after both suites exited.

## Measuring cold starts with generated scenes

Use the [performance tools](../performance-tooling.md) and a saved control directory containing the earlier `src/` tree. Build the production bundle and control once. In another terminal run `npm run bench:browser` on port 8091. The default comparison page and this example use `step-scenes`. The tables above cover the original eight groups.

```sh
npm run build:src
npm run bench:bundle -- control --source "$CONTROL_DIR"
for order in control,dist,wasm dist,wasm,control wasm,control,dist
do
    npm run bench:headless -- cold "engines=$order&folders=step-scenes&rounds=1"
done
```

For each engine and model, take the middle of the three reported values in each column, including the benchmark's combined `load+first` column. Verify the import output for every generated scene before comparing timings. The historical display measurements ran both engines concurrently.
