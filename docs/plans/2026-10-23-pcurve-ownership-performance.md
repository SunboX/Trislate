# Pcurve ownership and allocation, 2026-10-23

This continuation keeps reference geometry, parameter ranges, precision, endpoint continuation and mesh publication unchanged. Production changes are confined to retaining converted STEP geometry, copying generated pcurves efficiently, and avoiding a redundant straight-pcurve probe. The package version is 0.0.41. Concurrent viewer, knot-epsilon and exact-key improvements are preserved and documented separately in [the combined rendering report](2026-10-23-render-speed.md).

## Reference ownership boundary

STEP edge construction checks the topology transfer context for an existing edge before converting its geometry. Edge repair also skips pcurve construction when the required curve-on-surface representation already exists. Seam edges have a separate check.

The JS mesh operation now owns read-only converted descriptors. Linker-owned arguments identify their STEP definition without adding serialized properties. Each distinct transfer wrapper is compared using all of its own data fields, including scale, angular units and edge corrections. Repeated requests for the same stable wrapper use its retained descriptor directly. Topology healing installs new wrappers when geometry changes. Consumers that modify geometry continue to copy it first. Standalone requests, foreign objects, accessors and worker-cloned input keep their previous conversion behavior. Nested scopes share ownership; completed, failed and asynchronously suspended operations release it.

This does not share mutable generated pcurves between faces or omit projection inputs. Generated-pcurve cache hits still return independently owned data. A copy factory captures the numerical arrays and property layout once, retaining hidden endpoint probes, sparse arrays, accessors, frozen metadata and IEEE signed zeros without inspecting every numeric property on every hit. Returned factories are created in separate helper scopes: the descriptor compiler's temporary property descriptors must not keep the original pcurve and pole arrays alive. A forced-GC regression fails on the earlier factory and confirms collection of the source curve, pole table and individual pole after this repair, while copied coefficients and signed zeros remain intact.

Curve projection first tries to fit a line on the surface. If the fit succeeds, the resulting pcurve is used directly. Once JS has that line or degree-one pcurve, both owner branches already return the same evaluator. The redundant 3D curve/surface lattice check is skipped; the explicitly requested endpoint-line diagnostic remains available. Curved-pcurve selection is unchanged.

## Measured isolation

Two fresh sequential processes per variant, in alternating order, compare the immutable baseline `0fe93340df765d3cdd21dae95b2f91c08c529101` with only this continuation's descriptor/copy changes. Source loaders exclude concurrent knot-epsilon, exact-key and viewer edits. Complete-result checksums include a distinct encoding for numeric negative zero. Every checksum matches across variants.

| Model | Baseline median | Retained descriptors | Retained descriptors and copy factory |
| --- | ---: | ---: | ---: |
| LQFP64 | 22.018 s | 14.997 s | 13.255 s |
| jack_in_the_box | 13.758 s | 13.599 s | 13.411 s |
| rear | 17.965 s | 16.480 s | 16.536 s |
| unterlaf | 7.797 s | 7.155 s | 7.130 s |

A separate paired test of the final copy factory measured LQFP64 at 12.628 s before the straight-pcurve shortcut and 11.803 s after it. Putting the diagnostic environment lookup before the representation check slowed other inputs; the retained condition reads that flag only for an eligible stored straight pcurve. See [the measurements](evidence/README.md#2026-10-23-pcurve-ownership-performance-results-json) for all individual runs and the combined report for final workspace timings. These measurements do not establish WASM-speed parity.

Full-result profiling found LQFP64 at 22.078 s before this work and 11.479 s with the current combined source. Repeated surface reconstruction, Cartesian conversion and iso-lattice extraction disappear from the dominant costs. Remaining costs include exact-key construction, geometry evaluation and garbage collection. The jack profile is dominated by triangulation and allocation rather than pcurve projection.

Additional whole-descriptor key memoization, immutable subtree snapshotting and packed-bit iterator experiments remain outside production. Subtree snapshotting improved a key-only workload but did not establish a useful complete-import gain. Packed-map trials preserved reference iterator order and complete model checksums, but their small CPU benefit was not sufficient to establish a reliable improvement while concurrent full suites were running. No tolerance, vertex budget, model identifier, topology fingerprint or prescribed connectivity was added.

## Verification

- 29 focused ownership, independent-copy, cache, collection and reference-projection checks pass. The collection regression fails on the pre-repair factory and passes on the retained implementation.
- Reference `TraceBSplineSurfaceNewton` coefficients and UV evaluations match exactly for nine generated cases: normalized lines, straight splines and curved splines, each at three scales.
- The two requested browser galleries load 68/68 and 108/108 cards. All 88 pairs have matching face summaries and cameras. Five AP203 summaries retain their existing reference-warning label while reporting no face mismatches; they are included in the reference comparisons.
- The [final expanded verification](2026-10-23-render-speed.md) repeats all 1,305 exact comparisons after the closure-retention repair, with zero differences. Final-source suite runs both pass: source suite 3,644 tests / 3,628 passed; consolidated suite 3,672 tests / 3,656 passed. Each retains 11 existing skips and five TODOs, with zero failures or cancellations. Their own frozen snapshot covers 1,376 source, test, tool, package and reference files; every hash remains unchanged.
- The first complete signed-zero-aware audit found all 88 complete SRC results unchanged. All 88 match reference rendering buffers and triangle order; 22 baseline models retain raw-double differences below Float32 rendering precision. The fresh audit after the closure-retention repair also preserves all 88 signed-zero-aware checksums and every reference attribute comparison, triangle order and retained/unused-node count.

Detailed local artifacts are retained under `output/pcurve-ownership-performance-20261023/`. The final audit and suite exit statuses, complete reports and source hashes are retained there. The final timing run starts after all test/audit workers finish and confirms the same frozen source hashes afterward.

## Final comparison against WASM

Three fresh processes per model and source version, with alternating before/after order and no test/audit workers competing for CPU. Every process invokes checked-in reference WASM and SRC with identical null parameters. Only the importer calls are timed; checksum serialization and reference comparison happen afterward. Every run passes strict rendering comparison and preserves the complete signed-zero-aware source digest.

| Model | Baseline SRC | Final SRC | WASM |
| --- | ---: | ---: | ---: |
| LQFP64 | 21.240 s | 11.438 s | 2.754 s |
| jack_in_the_box | 13.258 s | 13.347 s | 2.162 s |
| rear | 17.779 s | 15.434 s | 4.087 s |
| st203-bapl | 16.749 s | 10.025 s | 2.298 s |
| socks | 4.438 s | 4.184 s | 1.157 s |
| turbine | 9.458 s | 8.706 s | 2.883 s |
| unterlaf | 7.333 s | 6.953 s | 0.721 s |

The WASM-speed target remains unmet for these seven slow models. LQFP64 and st203-bapl show the largest improvements. The jack timings are effectively unchanged within fresh-process variation; its remaining profile is dominated by triangulation, evaluation and garbage collection. The 22 existing raw-double mismatches against reference remain unchanged, while every original gallery model retains exact Float32 rendering parity, triangle order and complete pre-change source output.

A separate diagnostic LQFP run recorded 21,344 generated-pcurve requests: 14,374 hits, 6,970 generations and 2,874 evictions under the existing 4,096-entry limit. A larger temporary cache retained identical output and reduced generations to 6,128. The production limit remains unchanged: further retention needs a general bounded-memory policy and validation across varied supports, ranges and owner lifetimes. No projection seeds, precision fields or ranges were removed to force reuse.

Final portable artifacts: [verification archive](evidence/README.md#2026-10-23-pcurve-ownership-performance), [SHA-256 index](evidence/README.md#2026-10-23-pcurve-ownership-performance), and [final LQFP browser comparison](evidence/2026-10-23-pcurve-ownership-lqfp.png). The archive contains the suite exit statuses, full before/after gallery reports, reference timing runs, frozen source hashes and focused regression logs. Complete suite TAP logs and the expanded reference matrix are included in the [combined rendering evidence](evidence/README.md#2026-10-23-render-speed).
