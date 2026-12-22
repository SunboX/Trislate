# Cold STEP imports in 0.0.82

SRC matched or beat shipped WASM on **191 of 233** cold imports. The 0.0.81 control did so on 187 in the same measurements. **42 models still took longer.** The summed cold medians were 54.093 seconds for 0.0.82, 54.540 seconds for 0.0.81 and 64.219 seconds for WASM. The change in elapsed time was -0.82% relative to the JS control and -15.77% relative to WASM.

[Full comparison by model](evidence/README.md#2026-12-19-082-cold-csv) · [Six more rounds on the original 41](evidence/README.md#2026-12-19-082-focused-csv)

## The earlier 41

Three of the 41 models that trailed WASM in [0.0.81](2026-12-19-step-import-0.0.81.md) reached the target in the new full run. The 0.0.81 control trailed WASM on all 41 in that run. Four of the other 192 models missed the target with 0.0.82. Timing variation alone can change which engine wins a close comparison.

| Cold measurements | Models | 0.0.81 ms | 0.0.82 ms | WASM ms | 0.0.81 ≤ WASM | 0.0.82 ≤ WASM | 0.0.82 ≤ 0.0.81 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Earlier 41 in the full run | 41 | 16,202.1 | 16,080.6 | 14,492.7 | 0 | 3 | 29 |
| Other 192 in the full run | 192 | 38,338.0 | 38,012.2 | 49,726.0 | 187 | 188 | 139 |
| Earlier 41 measured separately | 41 | 16,077.2 | 15,903.1 | 14,244.9 | 0 | 2 | 35 |
| Identical public results in the separate check | 37 | 12,400.7 | 12,285.9 | 11,262.0 | 0 | 1 | 32 |

A separate check interleaved all three engines for each model, covering all six possible orders. Compared with 0.0.81, **33 models got faster, six got slower and two tied** to the nearest 0.1 ms. The summed medians fell by 174.1 ms (1.08%). These measurements do not replace individual timings in the full table.

Only `st203-bapl.stp` and `nist_ctc_05_asme1_ap242-e1.stp` beat WASM on median cold time in this check. No model beat or tied WASM in all six rounds, and 37 missed the target every time. Engine loading took 1,150.1 ms across these inputs versus 788.6 ms for WASM. The first call alone met the target on 5 models. The table below lists the six largest remaining gaps in this focused check.

| Model | Same output as WASM | 0.0.81 ms | 0.0.82 ms | WASM ms | JS change ms | Gap to WASM ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `steptools-ap203/tork.stp` | No | 1456.5 | 1452.4 | 944.8 | -4.1 | 507.6 |
| `steptools-ap203/piston.stp` | No | 372.4 | 363.2 | 244.8 | -9.2 | 118.4 |
| `pcb-components/CK-6.35-636-6P.step` | Yes | 403.8 | 401.3 | 344.9 | -2.5 | 56.4 |
| `nist-pmi-ap203-geometry-only/nist_ftc_10_asme1_rb.stp` | Yes | 431.4 | 425.2 | 368.8 | -6.2 | 56.4 |
| `steptools-ap203/unterlaf.stp` | Yes | 632.2 | 624.8 | 569.9 | -7.4 | 54.9 |
| `pcb-components/0805.step` | Yes | 546.8 | 545.3 | 494.2 | -1.5 | 51.1 |

### Where the cold gap remains

For the 37 models with identical public output in this focused check, SRC took a combined 1,023.9 ms longer than WASM on cold imports. The first call contributed more of the gap than engine loading. On 14 models SRC trailed WASM on cold time and caught up on the immediate repeat. The repeat uses a worker that already imported the same model, so it cannot establish cold performance.

| Operation on 37 identical results | SRC ms | WASM ms | Difference ms | SRC ≤ WASM |
| --- | ---: | ---: | ---: | ---: |
| Load | 1,037.0 | 712.4 | +324.6 | 0 |
| First call | 11,242.0 | 10,537.0 | +705.0 | 4 |
| Load and first call | 12,285.9 | 11,262.0 | +1,023.9 | 1 |
| Immediate repeat | 6,029.6 | 6,181.4 | −151.8 | 15 |

The table sums per-model medians. Each operation has its own median, so load and first call do not add up exactly to the combined time.

## Cold results across all 233

Each row sums per-model medians for that group. Cold time includes loading the engine and the first call on a fresh worker. The CSV files report differences in milliseconds. A positive gap means the current JS took longer.

| Folder | Models | 0.0.81 ms | 0.0.82 ms | WASM ms | 0.0.81 ≤ WASM | 0.0.82 ≤ WASM | 0.0.82 ≤ 0.0.81 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 34 | 8,834.2 | 8,844.4 | 10,845.3 | 26 | 27 | 16 |
| steptools-ap203 | 54 | 20,310.1 | 20,110.3 | 23,027.6 | 41 | 42 | 43 |
| Retired group B | 74 | 6,618.5 | 6,535.8 | 8,308.6 | 71 | 71 | 57 |
| Retired group S | 30 | 3,816.6 | 3,777.6 | 4,216.5 | 21 | 21 | 22 |
| Retired group M | 9 | 2,067.2 | 2,038.6 | 1,973.3 | 4 | 4 | 7 |
| nist-pmi-ap203-geometry-only | 11 | 4,023.7 | 4,023.0 | 4,080.4 | 6 | 6 | 6 |
| nist-pmi-ap203-with-pmi | 5 | 2,204.9 | 2,175.7 | 2,664.6 | 5 | 5 | 5 |
| nist-pmi-ap242-with-pmi | 16 | 6,664.9 | 6,587.4 | 9,102.4 | 13 | 15 | 12 |
| All eight | 233 | 54,540.1 | 54,092.8 | 64,218.7 | 187 | 191 | 168 |
| Identical public results | 228 | 50,169.7 | 49,784.6 | 60,316.0 | 186 | 189 | 163 |

| Operation | Models | 0.0.81 ms | 0.0.82 ms | WASM ms | 0.0.81 ≤ WASM | 0.0.82 ≤ WASM | 0.0.82 ≤ 0.0.81 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Load | 233 | 6,675.4 | 6,671.7 | 4,962.5 | 2 | 2 | 133 |
| First call | 233 | 47,846.6 | 47,391.8 | 59,198.7 | 197 | 195 | 172 |
| Load and first call | 233 | 54,540.1 | 54,092.8 | 64,218.7 | 187 | 191 | 168 |
| Immediate repeat | 233 | 27,228.9 | 26,772.1 | 35,404.1 | 178 | 183 | 193 |

The largest cold gap was `tork.stp` (501.8 ms). On the 228 pairs with identical public results, 39 were slower, led by `nist_ftc_07_asme1_rd.stp` (64.4 ms).

### Repeatability

All folders passed the 0.0.81 repeatability check. For each engine within each folder the slowest round total was within 10% of the fastest. No folder was rerun.

Across the final three rounds, 183 models met the target every time, 34 missed every time, and 16 changed order.

### Nine more repeatability checks

The four new misses and the five largest slowdowns outside the earlier 41 were measured again with all six engine orders. All nine had lower median cold times than the 0.0.81 control on recheck. The four misses remained slower than WASM on median time. `gehaeuse` met the target in three rounds. The other three missed in every round.

The first numeric column is the change from 0.0.81 to 0.0.82 in the full run. The remaining columns describe the separate six-round check. All durations are in milliseconds.

| Model | Full run JS change | 0.0.81 | 0.0.82 | WASM | Rounds ≤ WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| `B47` | -0.9 | 147.7 | 146.8 | 128.6 | 0 / 6 |
| `B15` | -0.1 | 131.9 | 129.9 | 114.3 | 0 / 6 |
| `B46` | +2.6 | 131.1 | 129.7 | 123.8 | 0 / 6 |
| `steptools-ap203/gehaeuse.stp` | +1.7 | 208.9 | 206.8 | 204.3 | 3 / 6 |
| `M2` | +2.8 | 130.1 | 129.9 | 137.4 | 6 / 6 |
| `S36` | +3.0 | 94.2 | 93.7 | 119.3 | 6 / 6 |
| `nist-pmi-ap203-geometry-only/nist_ctc_01_asme1_rd.stp` | +8.3 | 228.6 | 228.2 | 275.2 | 6 / 6 |
| `nist-pmi-ap242-with-pmi/nist_stc_10_asme1_ap242-e2.stp` | +9.5 | 517.2 | 513.8 | 850.4 | 6 / 6 |
| `pcb-components/LQFP64.step` | +35.1 | 1507.1 | 1437.1 | 1921.3 | 6 / 6 |

### Measuring the cost of the missing face occurrences

The reference reader skips some oriented faces on three inputs. This **separate diagnostic** compares SRC on the original to WASM on both the original and the equivalent in-memory STEP construction. The equivalent reference result had to match the complete JS output before timing. Each column gives the median of six cold rounds in milliseconds.

| Input | SRC original | WASM original | WASM with all face uses |
| --- | ---: | ---: | ---: |
| filler.stp | 194.8 | 151.1 | 185.5 |
| piston.stp | 365.2 | 241.5 | 338.2 |
| tork.stp | 1383.2 | 932.8 | 1510.6 |

For `tork`, shipped WASM reads 310 of the 529 face occurrences. With all 529 present, SRC finished 127.4 ms sooner. With equivalent geometry, SRC still took 27.0 ms longer on `piston` and 9.3 ms longer on `filler`. Materializing face occurrences also changes the record stream. These timings describe the equivalent inputs and cannot isolate the time spent on individual faces.

## Gallery display

SRC displayed the first model no later than WASM on 8 pages and completed all cards no later on 3. The summed completion times differed by 230.3 ms. These are three-navigation medians in milliseconds per folder. Completion includes two frames after the final card was ready.

| Folder | First SRC | First WASM | Complete SRC | Complete WASM |
| --- | ---: | ---: | ---: | ---: |
| pcb-components | 256.7 | 256.8 | 2428.1 | 2628.5 |
| steptools-ap203 | 271.5 | 282.2 | 4996.1 | 5178.5 |
| Retired group B | 155.4 | 187.8 | 763.7 | 696.2 |
| Retired group S | 171.9 | 200.3 | 647.0 | 564.2 |
| Retired group M | 198.8 | 233.5 | 696.9 | 597.8 |
| nist-pmi-ap203-geometry-only | 310.8 | 364.4 | 1297.3 | 1080.5 |
| nist-pmi-ap203-with-pmi | 318.1 | 480.6 | 1013.5 | 1010.4 |
| nist-pmi-ap242-with-pmi | 277.2 | 343.5 | 1898.3 | 2215.1 |
| All eight | 1960.4 | 2349.1 | 13740.9 | 13971.2 |

## What changed

The changes are in the JavaScript importer. The gallery logic, benchmark worker, reference binaries, reference digests and STEP input bytes stayed unchanged. The importer does not retain model results between calls.

- **STEP argument lists.** The private record reader now passes the base slot of each argument list down the call stack. It handles references, sublists, markers and empty strings in the list loop. A nested list copies its values before its parent reuses the slots. The normal lexer still handles whitespace, escapes and fallback syntax.
- **Intersections.** The section-point evaluator computes the signed U and V residuals used by pcurve separation residual and Jacobian. The previous implementation also solved a two-by-two system and discarded the answer. The root search still computes its search direction when required.
- **Analytic surfaces.** Cone points and analytic first derivative evaluations compute sine and cosine from one reduction per angle. The kernels reuse the high word already inspected by the caller. Cone evaluation follows the slant-distance and frame order in cone point evaluation. The first derivative path preserves the distinct torus clipping rules. The two-number scratch array holds no surface references.
- **B-spline projection.** Analytic walks on an unobserved, importer-owned support can reuse a converted control net. Each walk keeps an independent adaptor so its active spline span cannot affect the next walk. Caller-owned and uncacheable surfaces still get independent conversions.
- **Extrema.** In a regular grid block whose faces all own the same relative corner, neighboring interior faces own different nodes. The preceding-face comparisons in surface distance minimization exclude those nodes as minima. The scan records the last row and column needed by later blocks and tests the viable border candidates. Mixed blocks and the final grid row and column retain their reference traversal order.
- **Rational B-splines.** In an active evaluation scope without cache tracing, the second homogeneous polynomial is evaluated in four local scalars, preserving the operation order of the four-component evaluator. Point evaluation divides by the weight. Derivative evaluation multiplies by its reciprocal, matching rational surface differentiation. Traced and standalone evaluations retain the intermediate arrays.
- **Delaunay adjustment.** A private graph can skip the two frontier adjustment rounds and cleanup when its link incidences establish that all three operations leave the graph unchanged. The guard checks link coverage, orientation, free-link incidence and the absence of fixed links and live super-triangle vertices. Sparse or inconsistent graphs still run the full adjustment.
- **Mesh assembly.** For an identity location the writer resolves the source and retained working point in one pass. It preserves the precedence of explicit working points, registered snapshots, original unit-scale coordinates and scaled coordinates. Transformed points still follow the original placement arithmetic.

### Isolated measurements

These checks measure individual stages. The end-to-end tables above include the costs of every stage and browser startup of the importer.

| Operation | Measured change | Correctness check |
| --- | --- | --- |
| STEP parsing on the earlier 41 | 326.3 and 325.1 ms for identical controls, 312.2 ms for the candidate | All 41 models and 10,000 synthetic inputs in strict and recovery modes |
| Section-point evaluation, five passes over 565 real crossings | 49.66 to 45.68 ms | Reference intersection parameters and shared endpoints |
| Analytic first derivative and cone evaluation, 236,730 calls | 30.52 to 18.03 ms in a two-way replay | Exact reference point evaluation and first derivative samples and six full WASM results |
| Private B-spline projection | Surface encodings fell from 11 to 1 on `S5` and 94 to 44 on `0805` | Same grid counts, 18 matching JS and WASM results |
| Extrema, two passes over 1,451 grids | 46.28 to 37.87 ms | Ten reference seed sequences and 1,053 additional boundary-heavy grid comparisons |
| Rational surface kernel, 192,000 evaluations | 24.30 to 20.48 ms | 900 reference samples including both division orders |
| Initial Delaunay replay | 359.5 to 343.8 ms on 2,079 calls | 4,822 matching graph summaries and 41 matching public results |
| Identity-location writer, eight groups | 17.85 to 14.74 ms | Reference location traces and 192 additional ownership and placement comparisons |

I discarded a trigonometric lookup table, an extra spline-span cache, deferred Delaunay adjacency updates and four cone or cylinder projection experiments. They added work or failed to give a consistent benefit. Six alternate bundle layouts saved at most about one millisecond of loading. The fastest duplicated the shared geometry code in the worker. The existing shared bundle remains in place.

## Reference checks

The direct public comparison covers hierarchy, units, colors, positions, normals, connectivity, face ranges and unused nodes. The [established reference discrepancies](2026-12-19-step-import-0.0.79.md#reference-comparison) use an independent in-memory construction solely for diagnosis.

| Parameters | Exact with shipped WASM on original bytes | Exact with 0.0.81 |
| --- | ---: | ---: |
| Defaults | 228 / 233 | 233 / 233 |
| Absolute deflection 15, angle 3 | 228 / 233 | 233 / 233 |
| Inch output, relative deflection 0.001, angle 0.65 | 229 / 233 | 233 / 233 |

All 699 public results matched 0.0.81 and the repository reference. A direct field comparison across all 24 folder and parameter combinations identified the same 14 differences. The equivalent reference inputs matched the complete JS output in all 14 cases.

- Explicit oriented face occurrences restore 19, 66 and 529 faces for `filler`, `piston` and `tork`. Shipped WASM reads 11, 38 and 310 from the original files.
- Correct working-unit extrusion limits restore the specified 15.24 mm trim for `socks`. Inch output already agrees.
- Disambiguating the unused end pole of the closed spline in `st203-bapl` leaves the active interval unchanged and resolves the competing seam projections.

All 466 cards rendered across the eight pages. The 228 matching pairs had identical pixels and metadata. One extra pair, `socks`, had identical pixels despite a difference in the result. Comparing 0.0.82 with 0.0.81 showed no changes to any frame, camera, color or geometry totals. All 37 calibrated views matched the previous build. Scrolling, dragging each viewport and resizing also passed.

### Wider fixture set

Across [2,791 historical fixtures](evidence/README.md#archived-recovery-inputs) at the same three settings, the 8,371 completed mesh hashes matched 0.0.81. Both engines timed out on the inch runs of `Gn096.stp` and `N114.stp`. The shipped WASM build threw on another 27 inputs. Of the 8,344 comparable cases, 7,505 matched WASM and 839 had pre-existing differences. These checks cover mesh hashes, a narrower comparison than the full public results above.

The concurrent corpus run showed an unusually long import of `nist_ftc_07_asme1_ap242-e2.stp`. The slowdown did not repeat in isolation. Six paired Node rounds measured 765.6 ms for 0.0.81 and 741.4 ms for 0.0.82. Five warmed Chrome rounds measured 350.6 and 347.5 ms respectively, with WASM at 361.7 ms. The separate six-round cold check measured 629.8 ms for both JS builds and 584.6 ms for WASM.

### Test suites

| Command | Passed | Failed | Skipped | TODO |
| --- | ---: | ---: | ---: | ---: |
| `npm run test:src` | 6,795 | 0 | 11 | 3 |
| `npm test` | 6,823 | 0 | 12 | 3 |

## Measuring the generated scenes

With a copy of the previous release containing its `src/` directory, run `npm run bench:bundle -- root-c81 --source /path/to/0.0.81`. Build the current bundle with `npm run build:src` and serve the checkout with `npm run bench:browser`. Use the generated `step-scenes` gallery in the [current manifest](../../test/testfiles/models-manifest.json). The tables above retain the original eight groups.

```sh
for order in root-c81,dist,wasm dist,wasm,root-c81 wasm,root-c81,dist
do
    npm run bench:headless -- cold "engines=$order&folders=step-scenes&rounds=1"
done
```

The [cold worker](../../tools/browser-bench/cold-worker.js) fetches the same STEP file before starting its clock. A new worker loads each engine and calls `ReadStepFile` with fresh bytes and default parameters. Cold time measures from engine loading through the first completed import. The immediate second import is timed separately. Cold medians use the combined duration in each round, so adding the independently calculated load and first-read medians may give a different result. Starting the worker, fetching the model and drawing it are outside this timing.

The full comparison uses three fresh browser launches per folder with each engine in each position once. The additional historical check used the 41 positive cold gaps in the [0.0.81 report](evidence/README.md#2026-12-19-081-cold-csv), sorted by descending gap. It ran the same worker serially for all three engines on each model before advancing to the next model. Six rounds used all six engine permutations for every model. The starting model advanced by seven entries per round. Each engine started twice, ran second twice and finished last twice. The reported medians come from those six samples per engine. Wins per round are counted before rounding to tenths of a millisecond.

For the historical display timings, both engines ran concurrently for three rounds. The measurements included resource loading, worker startup, queueing and drawing. See [performance tooling](../performance-tooling.md) for the public digest and reference corpus commands.
