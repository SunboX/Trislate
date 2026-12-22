# Pcurve retention and interpolation allocation, 2026-10-24

> This report records an earlier frozen measurement stage. The original 64 raw numeric failures have since been fixed. Frozen v266 (package 0.0.46) passes all 1,569 strict/raw reference comparisons, 3,859 source tests with zero failures, and all eight browser pages. WASM-speed parity remains open. See [the current reference numeric and performance record](2026-10-24-raw-reference-numeric-parity.md) for subsequent changes, rejected experiments and current verification.

This continuation starts from `f951490` and keeps the previous rendering, STEP descriptor ownership, numerical operation order and projection inputs. The current combined checkout package version is 0.0.43. Work proceeds in the current checkout; no model identifiers, topology fingerprints, target mesh counts or parameter quantization select production behavior.

## Reference construction and ownership

Missing pcurve construction returns when the required edge/surface/location representation already exists, treating seams separately (edge repair). Its successful projection is installed with edge geometry update, retaining the representation for later consumers. Pcurve approximation runs line fitting before cubic approximation and retains repaired endpoint probes (curve projection onto a surface).

The operation-local JS generated-pcurve cache previously discarded entries after 4,096 curves. An isolated diagnostic showed repeated projection caused by this capacity, rather than changed inputs. Retention now uses an estimated 64 MiB storage budget, matching the existing JS extrema-workspace memory policy. The accounting includes exact UTF-16 keys, numerical snapshots, nested arrays and copy plans. This is an engine-independent storage estimate, not a bound on the process heap or a reference geometric constant. Least-recently-used eviction still only reruns the unchanged construction algorithm; it cannot alter precision or output.

Conical interpolation now uses the same operation-local ownership. Its construction identity and optional working curve domain are additional exact key inputs. Complete source/support data, units, projection precision, endpoint seeds and other existing walk inputs remain in the key. Every hit produces independent pcurve arrays, including working coefficients and hidden endpoint probes. Mutable face-local projectors, seam state and owner evaluators are not shared. Diagnostic requests execute the original construction.

Exact geometry encodings are interned within the same scratch budget. Linker-owned converted descriptors have a documented read-only lifetime, so their identity can reuse the token after the first complete encoding. Foreign descriptors, working copies and mutable input are encoded on every request and share a token only when all encoded fields match. IDs belong to the pcurve cache operation and are never recycled on eviction or when a nested descriptor scope ends. The canonical encoding strings are also accounted for in the budget. Options, endpoint continuation and path-specific inputs remain separate exact values.

The endpoint-only conical memoization and factored interpolation-matrix prototypes are not retained: neither established a useful complete-import benefit.

## Wire-stage ownership and allocation

The original gallery's foot-unit audit exposed an existing divergence on a B-spline trim. The immutable `f951490` source and the pre-change combined checkout both produced the same mismatch. A topology trace with wire gap repair disabled (mode 0) retains the original line; ordinary healing converts it to a degree-one spline and moves its endpoint to the adjacent pcurve midpoint. The trace covers endpoint adjustment, gap repair and gap detection for the pcurve. Reference output normals differ because the retained UV boundary controls later link-midpoint refinement.

JS topology preparation already performed this bend, but only conical faces retained the original wire gap repair tolerance state. A later B-spline wire replay started with enlarged final vertex tolerances, suppressing the previously accepted bend. B-spline owners now retain that wire-stage state too. The replay checks the complete retained pcurve data, sampled interval and topological endpoint inputs before using it: shared topology replacements can produce a different curve and require their own state. The first broader candidate failed a second wire whose retained pcurve had changed; it was rejected before final verification, and that case is now a regression test.

Each snapshot contains only its wire's incident edges and vertices. Wire gap repair reads those identities; whole-shape maps are unnecessary. A diagnostic import of LQFP64 counted 384 wire snapshots, reducing copied tolerance-map entries from 2,739,456 to 4,344. This count describes Map entry allocation, not measured heap bytes or a complete-import speedup. Exact construction keys add their own storage. Each replay receives independent mutable maps, and accepted tolerance growth is published monotonically into the shared state.

Reference rendered-face regressions cover millimeter, inch and foot modes and the structurally different replacement case. Unit tests cover isolated snapshots, later tolerance growth, independent replay ownership, changed full pcurves, signed zeros, changed intervals and changed endpoints.

## Verification

The frozen source passed `npm run test:src`: 3,675 passed, zero failed, 11 skipped and five TODO (3,691 total). `npm run test:baseline` passed all 28 tests. Six new chronology and snapshot regressions pass; the foot-unit face failed against the immutable pre-change source. Earlier focused pcurve and ownership suites passed 43 tests. The final verification checks 5,089 source, test, tool, fixture, package and reference-reference file hashes for drift.

The original two galleries pass all 264 strict rendering comparisons across default, inch and foot modes. Every complete default and inch source result is unchanged. Foot changes only the corrected retained-pcurve case. There are still 22 default, 22 inch and 20 foot model/settings pairs with pre-existing raw numeric differences; these are recorded separately from rendering, node retention, connectivity, triangle order, hierarchy and metadata. This is not a claim of bitwise equality on those 64 pairs.

The six historical galleries pass all 1,305 exact reference comparisons across nine parameter settings. Positions, normals, signed zeros, connectivity, triangle order, metadata and retained/unused nodes are checked. Previous control-matrix digests used ordinary JSON; this run explicitly encodes negative zero, so those digest strings are not compared across encodings. A direct two-encoding check confirms that difference, and the reference comparison summaries remain available in the evidence.

Browser checks completed 68/68 ready cards in the PCB gallery and 108/108 in AP203. All 88 pair summaries and camera states match. AP203 retains five reference-reference warnings, with every pair included in the audits. The saved LQFP64 and unterlaf screenshots were inspected. The isolated browser session was closed; the user's server remains running.

## Performance

Fresh-process measurements use identical null parameters, strict reference rendering comparison and a signed-zero-aware digest of the complete source result. Three rounds alternate before/after order. Test and audit workers finish before timing starts. These measurements cover import/tessellation time, not GPU frame time.

The earlier isolated 42-run benchmark applies only the six pcurve ownership/cache files to immutable `f951490`. Median seconds:

| Model | Before | Pcurve patch | Change |
| --- | ---: | ---: | ---: |
| LQFP64.step | 12.249 | 10.758 | -12.2% |
| jack_in_the_box.stp | 13.941 | 13.819 | -0.9% |
| rear.stp | 16.698 | 15.830 | -5.2% |
| st203-bapl.stp | 10.543 | 9.468 | -10.2% |
| socks.stp | 4.488 | 4.605 | +2.6% |
| turbine.stp | 9.278 | 9.402 | +1.3% |
| unterlaf.stp | 7.567 | 6.823 | -9.8% |

The completed 42-run benchmark compares `f951490` with the final combined checkout, including the retained wire-state fix and the concurrently developed control-evaluation/parser changes. All complete null-parameter results retain their baseline digest. Median seconds:

| Model | Before | SRC | WASM | SRC / WASM |
| --- | ---: | ---: | ---: | ---: |
| LQFP64.step | 11.300 | 9.656 | 2.733 | 3.53x |
| jack_in_the_box.stp | 12.987 | 10.023 | 2.115 | 4.74x |
| rear.stp | 15.524 | 14.362 | 4.074 | 3.53x |
| st203-bapl.stp | 9.935 | 8.516 | 2.281 | 3.73x |
| socks.stp | 4.299 | 3.288 | 1.144 | 2.87x |
| turbine.stp | 8.718 | 8.642 | 2.830 | 3.05x |
| unterlaf.stp | 7.010 | 6.176 | 0.719 | 8.59x |

The overall WASM-speed target remains unmet. The final profile still identifies garbage collection, exact geometry-key construction, B-spline evaluation and projection work. Shared frozen-pcurve borrowing was rejected: it increased CPU work in the diagnostic run and violates a legitimate wire-shift mutation path. A wider edge-parameter cache did not establish a useful full-import improvement. Endpoint-only conical memoization, array-subtree keys and interpolation-factor reuse also remain diagnostic prototypes.

## Evidence

The [results](evidence/README.md#2026-10-24-pcurve-retention-performance-results-json) record timings, limits, source hashes and verification. The [original archive and index in Git](evidence/README.md#2026-10-24-pcurve-retention-performance) include retained production modules, relevant tests, complete reference reports, test logs, source snapshots, timing rows and inspected screenshots. No model-specific production rules or new CAD fixtures were added.
