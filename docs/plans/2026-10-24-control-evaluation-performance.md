# Deflection-control evaluation and UV lookup performance

> This report records an earlier frozen measurement stage. The original 64 raw numeric failures have since been fixed. Frozen v266 (package 0.0.46) passes all 1,569 strict/raw reference comparisons, 3,859 source tests with zero failures, and all eight browser pages. WASM-speed parity remains open. See [the current reference numeric and performance record](2026-10-24-raw-reference-numeric-parity.md) for subsequent changes, rejected experiments and current verification.

The optimization separates the geometry needed by reference deflection control: registered mesh positions, point-only surface probes, and angular-check normals. Numerical formulas, UV round trips, working units, node identity, candidate order, tolerances and triangle connectivity remain unchanged. No fixture identity or topology fingerprint selects production behavior.

## Deflection control

Deflection-controlled Delaunay refinement reads the registered XYZ from the mesh node map and scales the stored UV independently. Recovering a registered position requires no surface evaluation or normal estimation.

Triangle-center, midpoint and minimum-size probes require a 3D point on the face. The importer evaluates the existing cached B-spline polynomial directly for these probes and applies the optional face transform afterward. Other supports retain their existing position evaluator.

The angular check compares the normals at both ends of a link only when both estimates on the underlying support return status zero. The importer computes these normals on demand and retains one result per stored UV during an immutable control pass. Non-regular estimates still skip the check. Positions and normals retain independent UV sources. Face placement does not change the underlying support normals.

The previous path computed a derivative-based point, a cached point and a regular normal for every stored node and position probe, then replaced registered positions afterward. These unused evaluations are removed. Diagnostic control decisions retain their original values and ordering.

The spatial grid hashes integer cell indices and walks neighboring cells explicitly. The JS UV broad phase now uses separate numeric V and U map keys, avoiding a joined string for every neighboring cell. The conservative cell width, unsafe-coordinate fallback, handling of unindexed nodes, V/U visit order and caller's exact coincidence predicate all remain unchanged. No integer packing or coordinate quantization is involved.

## Regression coverage

`reference-control-point-evaluation.test.mjs` constructs polynomial and rational B-spline surfaces of degrees 1/1, 2/3, 3/2 and 3/3 with unequal knot spans. It checks exact point evaluation output against the reference B-spline surface grid evaluator cached-span path through `TraceBSplineSurfaceNewton`, including signed zero, knot boundaries, extrapolation and millimeter/inch/foot coordinate scales. It also checks returned-array ownership, placement order, the unchanged angular normal evaluator and non-regular status in working units.

`uv-point-lookup.test.mjs` checks strict predicates, nearest-node ties, retries, appended registrations, unsafe coordinates and fallback scans. The additional regression compares the complete numeric-cell visit sequence and every possible early-accept prefix with a string-cell oracle, including signed-zero keys.

## Completed verification

The package version is 0.0.43. The fixed-source reference matrix passes **1,305/1,305 comparisons**: 113 retired models and 32 models in the three NIST galleries, each across all nine settings. All 54 reports are complete. Raw positions and normals, signed zeros, retained nodes, triangle connectivity and order, hierarchy and metadata match reference. All complete-result digests also match the earlier `0fe9334` parity baseline.

`npm run test:src` passes against the frozen production modules: **3,669 passed, zero failed, 11 skipped and 5 TODO** (3,685 total). All 631 production modules and 1,406 source/test/tool/reference files retain their recorded hashes. The reference binary and algorithm details are recorded separately. The focused point evaluation/UV regression run passes 15/15 checks. `git diff --check` passes.

## Fresh-process import timings

Three samples per variant alternate before/after order on Node 22.16.0, Apple M3 Max. All calls use null parameters. The before variant substitutes the three optimized modules from `f951490`; every other production module comes from the same immutable snapshot in both variants. Source-test and reference-matrix pools finish before these measurements. Each sample also runs the same reference import and strict reference rendering comparison.

All 42 complete source-result digests are unchanged, including signed zeros. The seven results also retain their earlier complete baseline digests, with unchanged reference binary hashes. The sum of the seven median SRC import times falls from **70.334 s to 65.047 s: 7.5% less time (1.08×)**.

| Model | Before SRC (s) | After SRC (s) | Time saved | WASM (s) |
| --- | ---: | ---: | ---: | ---: |
| LQFP64.step | 10.762 | 10.530 | 2.2% | 2.832 |
| jack_in_the_box.stp | 13.865 | 10.764 | 22.4% | 2.192 |
| rear.stp | 15.706 | 15.136 | 3.6% | 4.204 |
| st203-bapl.stp | 9.397 | 8.998 | 4.3% | 2.339 |
| socks.stp | 4.586 | 3.484 | 24.0% | 1.181 |
| turbine.stp | 9.338 | 9.328 | 0.1% | 2.936 |
| unterlaf.stp | 6.679 | 6.808 | -1.9% | 0.736 |

The largest measured gains are 22.4% for Jack and 24.0% for Socks. Turbine is effectively unchanged; Unterlaf is 1.9% slower in these medians. Performance varies with the input’s cost profile. WASM remains faster on all seven files.

The separate UV lookup microbenchmark falls from **64.248 ms to 16.195 ms (3.97×)** while visiting exactly the same 802,812 candidates. This measures lookup work only; the complete-import table is the relevant end-to-end result.

The classic PCB/AP203 benchmark set retains its preexisting raw-double/signed-zero differences on five files, with strict reference rendering equivalence and unchanged complete source outputs. LQFP64 and Turbine are raw-exact. The expanded matrix has zero raw differences across all nine settings.

## Evidence

The machine-readable result is [the archived JSON report](evidence/README.md#2026-10-24-control-evaluation-performance-results-json). Detailed artifacts are in `output/control-evaluation-performance-20261024/`, including all 54 final matrix reports, complete baseline digests, the full source-suite log, references, frozen source modules, the three before modules, timing pairs, and benchmark scripts.

The portable archive is [the archived run](evidence/README.md#2026-10-24-control-evaluation-performance); the neighboring `.json` index records archive and member SHA-256 hashes. Archive contents are verified against the index after writing. The frozen module copies are measurement inputs, with no Git metadata or separate worktree.

The quiet **30-import v525** batch compares accepted v512 with the complete shared-extrusion/grid correction in private v524 (adopted, formatted, as v527). All strict/raw reference comparisons and complete signed-zero-aware output digests are unchanged on the default benchmark imports. Median times (ms), v512 / v524: rear **10,558.4 / 10,675.4** (+1.1%), Jack **6,471.1 / 6,483.1** (+0.2%), LQFP64 **7,260.6 / 7,164.9** (-1.3%), M8 **2,295.7 / 2,242.0** (-2.3%), connector **1,876.8 / 2,030.3** (+8.2%). The additional healing work has a measurable connector cost and does not achieve WASM speed. Boundary conversion now reuses the existing transferred surface instead of rebuilding its poles once for every physical pcurve chain. Further profiling is required; correctness checks must not be disabled to hide that cost.

Connector profiling finds repeated extrema key encoding. A first private v530 attempt to consult an active evaluation context has no effect in the actual connector import: diagnostics record 7,150 unscoped extrusion projections and 7,150 full workspace resolutions. Do not count synthetic scoped passes as importer speed evidence. The later private **v538** retains transferred 3D curve poles and extrusion support during one synchronous generated-pcurve walk and scopes the reference lattice over that working support. Instrumented v539 confirms 3,354 scoped versus 3,796 unscoped projections, with 6,482 full workspace resolutions. Eleven focused reference tests pass, including complete ordered extrema/Newton states, synthetic extrusion bounds, mutable-topology isolation, and complete scaled imports. This is still an unadopted candidate; quiet whole-import timing is pending after competing verification jobs finish.

The private Newton evaluation candidate retains the first already-computed point evaluation residual. Later iterations can reuse second derivative's XYZ Horner point only on an interior polynomial B-spline extrusion; rational conversions, local trim endpoints and the other surface evaluators retain independent point evaluation. Replaying **32,258 captured reference states** yields zero acceptance or signed-zero-aware UV differences: 25,200 swept, 3,456 tensor, 2,450 precision/boundary and 1,152 large-coordinate cases. Fifteen focused tests pass. Combined v546 also passes the full default StepTools report **54 / 54**, while geometry-scope v538 preserves default PCB **34 / 34**. Quiet benchmark v561 is prepared for parity-only v534 versus combined v560, but has not started while the source suite and reference checks are active.

## Projection/Newton candidate decision, v561 quiet benchmark

The private combined geometry-scope/Newton candidate replays all 32,258 captured reference Newton states exactly, including accepted status and signed-zero UVs. The separate source suite fixtures continue to pass. Its isolated 30-import alternating benchmark against parity-only v534 shows no broad speed benefit: median rear 10,435.13 to 10,514.57 ms (+0.76%); Jack 6,405.68 to 6,394.36 (-0.18%); LQFP64 7,104.40 to 6,941.34 (-2.30%); M8 2,277.69 to 2,261.90 (-0.69%); A14 1,900.32 to 1,963.70 (+3.34%). Complete output digests remain identical. Therefore these three projection/Newton production-file changes remain private and were not adopted into v570. This result is not WASM speed parity. Evidence: `output/numeric-parity-20261024/bench-combined-v561-summary.json`, rows/hash/done records and `reference-newton-replay-v547.json`.

A later private grid candidate retains immutable edge chord differences and squared distances in the existing reference lattice workspace. This follows grid edge parameter calculation arithmetic without caching target-dependent ownership or evaluations. Twelve focused extrema tests pass; broader correctness and quiet timing remain pending.

## Working extrusion geometry retention, v593 timing and v595 verification

The grid-chord storage candidate was rejected: its quiet 30-import comparison regressed rear 1.64%, Jack 2.55%, M8 4.22%, A14 2.45%; LQFP changed -0.10%. Exact output stayed unchanged. Its extra Float64Array storage is not adopted.

The following candidate retains immutable extrusion geometry derived from operation-owned converted STEP supports. The complete variant includes transfer scale, scopes expire synchronously, independent evaluation copies share only validated immutable geometry, and foreign descriptors rebuild on every call. Boundary samples, meshing settings, projection targets and continuation state remain independent. An actual import diagnostic observes 9,358 owned conversion requests, 9,264 hits and 94 constructions. This is geometry retention, not face/mesh result caching.

A separate quiet alternating 30-import benchmark (v586 versus v590) preserves all strict/raw results and complete signed-zero-aware output digests. Source medians in milliseconds: rear 11,148.62 to 11,151.76 (+0.03%); Jack 6,595.92 to 6,504.38 (-1.39%); LQFP64 7,105.42 to 7,013.46 (-1.29%); M8 2,175.84 to 2,165.84 (-0.46%); A14 1,838.89 to 1,725.38 (-6.17%). WASM medians remain 4,134.06 / 2,126.88 / 2,732.85 / 626.14 / 668.43 ms respectively. This reduces conversion cost but does not reach WASM speed. Evidence: `output/numeric-parity-20261024/bench-derived-geometry-v593-summary.json`, rows/hash/done records.

Two new ownership/mutation regressions and existing scope tests pass. Additional focused reference extrema/grid/extrusion tests pass; current v595 also replays all 32,258 captured reference Newton states with zero differences. The formatted combined change is selected for full v595 acceptance checks, still pending. Diagnostic v591 and rejected projection/Newton candidate files were not copied into production.

### Registration-owned B-spline working positions (candidate 621)

Retaining exact node registrations also allows working-coordinate polynomial coefficients to survive across scalar point evaluation requests. The coefficient memo is independent of the adaptor's last-span state and belongs only to the current face registration. Previously, final working XYZ reconstruction had no active evaluation context and rebuilt coefficients for every interior node. The new node registry retains source and working points directly, without allocating per-node working-point provenance copies. Numeric equivalence is being checked against full reference imports and synthetic cache-history traces before timing acceptance.

Checkpoint 597 is now fully verified (3,909 passing tests; 2,080/2,097 exact matrix cases; unchanged gallery screenshots). Its final isolated timing, and candidate 621's timing, will be measured after all competing verification/probe/build jobs finish. The earlier candidate-590 measurements above do not establish the final frozen sources' performance.

### Completed isolated timing, v629

The interrupted v610 run was replaced by a complete isolated 60-import run using frozen v586, v597, v612 and v621. All strict/raw comparisons and complete signed-zero-aware output digests matched for every timed import. Current v621 source/WASM median times in milliseconds were: rear 10,592.20/4,020.33; Jack 6,454.94/2,091.05; LQFP64 6,836.54/2,702.17; M8 2,168.88/615.49; connector 1,688.84/657.39. The current implementation therefore remains approximately 2.5–3.5 times slower on this set.

The private v612 topology-copy candidate improved median source time relative to v597 by 4.12%, 3.79% and 4.07% for rear, Jack and LQFP64, and by 1.03% and 0.79% for M8 and the connector. Its direct field assignment can invoke inherited setters, so that candidate is not adopted. A prototype-free private copy variant preserves inherited-setter, accessor, alias and descriptor semantics in a focused graph test; its complete isolated import timing remains pending. Evidence: `output/numeric-parity-20261024/bench-final-v629-summary.json` and its rows, hashes and completion records.

### Isolated topology-copy candidate (snapshot 707)

A private candidate creates prototype-free plain topology objects and arrays, assigns ordinary writable data properties without invoking inherited setters, defines unusual descriptors explicitly, and restores the original prototype afterward. An adversarial graph check covers inherited setters, accessors, symbol keys, a data `__proto__` property, non-writable descriptors, aliases, cycles and prototype retention. The candidate was not installed in production.

Thirty fresh sequential imports across five models, three rounds and two frozen source snapshots preserved the complete signed-zero-sensitive output digest and strict mapped reference comparison for every pair. Median SRC times for baseline versus candidate were 10,542 versus 10,024 ms, 6,501 versus 6,305 ms, and 7,174 versus 6,915 ms for the larger imports; the two smaller imports were 2,190 versus 2,242 ms and 1,761 versus 1,814 ms. The corresponding combined WASM medians were 4,057, 2,113, 2,752, 624 and 672 ms. Verification processes were suspended during the benchmark and resumed afterward. The larger-import gain and small-import regressions need further investigation before accepting the candidate as a general optimization; the speed goal remains unmet.

### Fitter and object-only snapshot measurements (snapshots 743 and 749)

An isolated 45-import comparison used five models, three rotations and three frozen variants: the earlier source, the new analytic fitting path, and an object-only variant of the safe snapshot-copy experiment. The current and candidate source digests were identical on every pair. Median SRC times for earlier/current/candidate were 10,714/10,918/10,745 ms, 6,526/6,514/6,515 ms, 7,261/7,204/7,747 ms, 2,207/2,181/2,267 ms and 1,731/1,757/1,769 ms. The corresponding WASM medians were 4,040, 2,106, 2,733, 619 and 662 ms. The object-only candidate is rejected because it regresses several cases; it was not installed. The earlier frozen source and suite processes were suspended during this measurement and resumed afterward. The actual user's speed goal remains unmet.

### Operation-scoped reference projection reuse (snapshot 753)

The uneven-parameter speed decision now uses the existing operation-local geometry scratch cache keyed by exact curve geometry, working scale and trimmed domain. Successful analytic curve projection pcurves use the existing independently copied pcurve cache with the support and the same working inputs. The decision does not depend on the support, owner, meshing settings or endpoint hints, while the fitted pcurve is independent of pcurve construction's endpoint cache. Focused tests exercise changed geometry, domain and units, and verify that a caller cannot mutate a retained copy.

An isolated 18-import comparison across the coarse uneven-projection model, a large assembly and an electronic component, with three rotated pairs, preserved the full signed-zero-sensitive source digest in every pair and strict mapped reference comparison. Median uncached/cached SRC times were 6,447/6,396 ms, 10,871/10,817 ms and 6,911/6,927 ms; corresponding WASM medians were 2,181, 4,048 and 2,713 ms. These samples show small improvements in the first two cases and a 0.2% difference in the third, which is not distinguishable from timing noise. The broader WASM speed target remains open.

### Serialization key experiment (snapshots 779 and 782)

A private candidate replaced temporary array joining in the face-local rounded vertex key with string concatenation and avoided a duplicate map lookup. Three isolated alternating pairs on each of two larger imports preserved the complete signed-zero-sensitive result digest and passed strict mapped reference comparison. Median baseline/candidate SRC times were 11,316/11,361 ms and 6,732/6,724 ms; the differences are within run-to-run noise. A single additional component pair was 7,206/7,348 ms. The experiment was stopped after these results, the candidate was not adopted, and the suspended suite and matrix resumed. The broader speed goal remains open.

### Numeric-array topology copies (snapshot 809)

The mesh repair snapshot now copies ordinary dense numeric arrays with `slice` after verifying their prototype and property descriptors. Sparse arrays, accessors, non-writable elements and additional properties retain the existing descriptor-preserving path. The snapshot still preserves aliases and signed zero. Focused tests cover both paths.

In three isolated, alternating rounds per model, the median SRC import time decreased from 10,874 to 10,583 ms for the larger assembly and from 6,610 to 6,367 ms for the second; combined WASM medians were approximately 4,057 and 2,123 ms. Every timed import retained the complete signed-zero-sensitive digest and passed the strict mapped reference comparison. Verification jobs were suspended during timing and resumed afterward. This is a modest improvement, not WASM-speed parity. Evidence: `output/numeric-parity-20261024/bench-clone-v813-rows.json` and `bench-clone-v813-done.json`. Snapshot 815's full SRC suite subsequently passed 3,968 tests, with zero failures, 11 skips and five TODOs.

A later prototype combined the numeric-array fast path with prototype-free field assignment for ordinary topology objects. Three alternating rounds showed no reliable additional gain on the two larger imports, and the smaller import did not improve. The prototype was not adopted. A brief file-copy operation overlapped the smaller-model measurements, so they are not used as clean timing evidence; the earlier two-model samples preserve complete output digests. Evidence: `output/numeric-parity-20261024/bench-clone-v836-rows.json`.

Two later private candidates were measured with the competing audits paused and resumed automatically. Both retained identical signed-zero-sensitive complete output digests in all 12 paired samples. Extending the snapshot fast path to dense object arrays changed median SRC times from 10,600 to 10,476 ms on one assembly and from 6,346 to 6,465 ms on the other. Replacing repeated tolerance-publication flattening with nested iteration changed medians from 10,436 to 10,499 ms and from 6,325 to 6,336 ms. Neither result establishes a useful improvement, so neither candidate was adopted. The corresponding WASM medians were approximately 4,000–4,100 ms and 2,100 ms. Evidence is in `output/numeric-parity-20261024/bench-snapshot-v1027-rows.json` and `output/numeric-parity-20261024/bench-tolerances-v1030-rows.json`.


A later experiment special-cased the exact-key encodings for zero and unit values while preserving signed zero and every binary64 word. Its focused tests and 54,602 direct key comparisons on a complete import agreed, but isolated alternating three-pair timings did not justify the added branch. On the two measured imports the median source times were 10,294 vs 10,297 ms and 6,365 vs 6,757 ms for baseline and candidate respectively; reference WASM medians were approximately 4,054–4,075 ms and 2,154–2,187 ms. Complete signed-zero-sensitive output digests matched. The candidate was not adopted. Evidence is in `output/numeric-parity-20261024/bench-exact-v909-rows.json` and `exact-key-import-v894.log`.


Sharing the existing private immutable coordinate-provenance snapshots when copying points and UVs passed eight focused tests and 104 mutation and ownership comparisons. Isolated three-pair timings were inconclusive: source medians changed from 10,472 to 10,283 ms on one import and from 6,339 to 6,380 ms on the other, while signed-zero-sensitive complete output digests remained identical. The two measured WASM medians were about 4,040 ms and 2,100 ms. The candidate remains unadopted; evidence is in `output/numeric-parity-20261024/bench-working-v911-rows.json`.

A later private knot-span lookup candidate avoided calculating the exact binary64 spacing when a conservative bound proved neither adjacent-knot decision could use it. It agreed with the original on 625,000 generated span queries and passed focused B-spline tests. An isolated three-pair whole-import comparison preserved complete signed-zero-sensitive digests and strict reference comparisons, but median source times changed only from 11,111 to 11,069 ms on rear and from 6,399 to 6,443 ms on Jack. These differences do not establish a useful gain, so the candidate remains outside production. WASM medians were approximately 4,044 ms and 2,106 ms. Evidence is in `output/numeric-parity-20261024/bench-span-v1117-rows.json` and its completion record.

A private curve-window candidate avoided copying a local knot array and matched 388,890 generated numeric evaluations. It was rejected before end-to-end timing: a knot array with an accessor that changes its returned value exposed a different read order and result. The public evaluator must retain the original snapshot semantics, so the candidate is not used by production. A separate extrema-grid candidate retains squared distances between the immutable lattice nodes; its 3,200 repeated-target checks and reference-focused tests pass, but isolated full-import timing and broader verification are still pending.

A private per-curve two-entry endpoint query cache was not adopted: when compared directly with the already retained endpoint candidate, its extra validation made the focused repeated-query loop slower. A separate retained-control-point and point evaluation endpoint candidate is undergoing isolated complete-import timings; the reference endpoint and near-closure corrections are tracked independently in the parity report.

An isolated 64-import run compared the current source with the retained extrema-grid edge lengths, the reference endpoint/working-pole candidate, and their combination. All complete signed-zero-sensitive digests and strict reference rendering comparisons matched. Four-round SRC medians in milliseconds for baseline/grid/endpoint/combined were 11,250.5/11,172.9/11,082.2/11,125.2 on one assembly; 6,414.2/6,439.0/6,445.2/6,410.2 on a second; 2,129.6/2,132.8/2,171.3/2,122.6 on a mechanical part; and 202.8/204.5/202.1/205.4 on an electronic component. Corresponding baseline WASM medians were 4,046.9, 2,098.2, 616.9 and 122.7 ms. The grid-cache results do not establish a consistent improvement, so that candidate remains unadopted. A separate paired run is comparing the required reference point evaluation correction with and without the private working-pole/endpoint cache. Evidence: `output/numeric-parity-20261024/bench-geometry-v1145-rows.json` and `bench-geometry-v1145-done.json`.

A second isolated 32-import run compared the reference point evaluation endpoint correction alone with the correction plus operation-owned working-pole and endpoint retention. All complete signed-zero-sensitive source digests and strict reference rendering comparisons matched. Four-round median SRC times in milliseconds for uncached/cached were 11,237.8/11,065.6, 6,398.3/6,472.7, 2,137.0/2,122.6 and 204.5/203.6; corresponding WASM medians were 4,030.7, 2,103.5, 614.8 and 123.9. The cache did not improve consistently and remains unadopted. The reference point evaluation and closure corrections are correctness fixes and do not depend on it. Evidence: `output/numeric-parity-20261024/bench-endpoint-v1148-rows.json` and `bench-endpoint-v1148-done.json`.

Profiling showed many repeated projection requests across distinct caller-owned maps. A private bounded operation-owned result cache replayed the exact target and unit inputs and passed focused tests, but its additional validation was slower even in the repeated-endpoint microbenchmark. It was not installed; retaining the caller-owned cache behavior avoids additional state and memory.

A fresh profile showed approximately 5.3 million snapshot clone calls, mostly for primitive values. A private candidate skipped recursive calls for primitive object properties and Map/Set entries while preserving descriptor and alias behavior. Eighteen focused tests passed, but alternating snapshot microbenchmarks showed no reliable gain, so it was not installed.

A private deferred-cylinder-sampling candidate evaluated the endpoint probes first and deferred the remaining lattice points only for validated, operation-owned non-periodic B-splines. Foreign, malformed and accessor-bearing descriptors retained eager evaluation. It matched 1,600 direct owned/foreign cases, preserved observable accessor order in five adversarial cases, and matched all 233 default gallery models' raw positions, normals and indices. A second candidate retained fresh working-point provenance as scalar snapshots. In an isolated rotating 45-import comparison, all complete signed-zero-sensitive digests and strict reference comparisons agreed. Median SRC times in milliseconds for baseline/fresh-point/deferred-sampling were 11,063.5/10,952.9/10,784.9, 6,375.6/6,504.2/6,347.4, 6,737.1/6,623.1/6,770.7, 2,186.2/2,235.1/2,181.0 and 203.9/204.3/204.1 across the five imports. Neither candidate showed a consistent broad gain; neither was installed. Evidence: `output/numeric-parity-20261024/bench-candidates-v1168-rows.json` and its completion record.

A separate private experiment retained freshly evaluated circular-point provenance as scalar coordinates, leaving caller-owned points on their original snapshot path. Thirteen focused checks, 84 mutation/provenance comparisons and all 30 complete-import digests matched. Isolated baseline/candidate medians in milliseconds were 11,434.0/11,531.6, 6,420.8/6,509.1, 6,804.7/6,749.7, 2,154.7/2,168.0 and 205.9/204.4. This experiment also failed to establish a broad gain and was not installed. Evidence: `output/numeric-parity-20261024/bench-circular-v1170-rows.json` and its completion record.

An additional private cylinder preparation cache recorded 3,274 hits on one assembly and preserved 1,600 direct results, working UV provenance, independent mutations and all 30 complete-import digests. Its isolated baseline/candidate median times in milliseconds were 12,232.9/12,514.7, 7,120.9/7,058.7, 7,524.8/7,579.1, 2,282.0/2,298.8 and 215.0/225.0. The bookkeeping cost outweighed reuse on most inputs; the candidate is not installed. Evidence: `output/numeric-parity-20261024/bench-retained-cylinder-v1174-rows.json` and its completion record.
