# Rendering and import performance, 2026-10-23

Baseline: `0fe93340df765d3cdd21dae95b2f91c08c529101`, the committed exact-reference parity implementation. This pass reduces CPU work before rendering and GPU submission overhead without changing tessellation, arithmetic precision, triangle order or importer output.

## Changes

- The comparison viewer reuses the mesh's existing material for identical face colors and coalesces adjacent runs of the same material. It retains the original index/attribute buffers and face order. Nonadjacent colors remain separate draws.
- Linked STEP geometry descriptors are retained within one synchronous mesh operation. Transfer wrappers with distinct fields, including scale and angle conversion, retain separate descriptors. Unowned input objects and standalone requests remain uncached; scope cleanup releases all document ownership. This follows the transfer ownership in topology transfer context rather than sharing mutable face pcurves.
- Generated-pcurve cache entries build an independent copy plan once. Cache hits still return private mutable arrays and preserve hidden probes, property descriptors, sparse arrays and signed zeros. Factories capture private snapshots in separate scopes so the original coefficient arrays remain collectible.
- An already generated line or degree-one pcurve skips a redundant endpoint-line lattice check. Both existing branches return that same stored evaluator; reference pcurve approximation first calls line fitting and immediately accepts its returned curve. The explicit diagnostic probe remains available.
- Exact cache keys avoid reparsing property indices for proven dense arrays and directly retain ordinary finite numeric coordinates. Exceptional numbers, hidden properties, sparse arrays, cycles and accessors retain their original encoding/validation.
- The reference knot epsilon helper increments the same IEEE-754 bit pattern with two 32-bit words, avoiding BigInt allocation. Regression checks compare it against the previous independent BigInt definition across exponent ranges and word carries.

No model identifiers, coordinate tables, count targets, tolerance changes or approximate arithmetic were introduced. A streaming cache-key experiment was measured slower and discarded.

## Import measurement

Three fresh Node.js v22.16.0 processes per variant and model, default import settings, macOS arm64 on an Apple M3 Max with 16 logical cores and 48 GiB RAM. Baseline and optimized variants alternate order each round, after the verification workloads finish. The baseline source comes from an immutable `git archive` of the baseline commit. Each run uses `tools/profile-src-import.mjs`; elapsed includes import and complete-result digest serialization, excluding file I/O. All 30 complete serialized result digests match across each model's before/after runs. Times are medians, not a guarantee for other models or machines.

| Model | Baseline | Optimized | Speedup |
| --- | ---: | ---: | ---: |
| M8 | 5.132 s | 4.252 s | 1.21x |
| M9 | 1.013 s | 0.990 s | 1.02x |
| NIST AP242 CTC02 | 5.609 s | 4.108 s | 1.37x |
| NIST AP242 FTC10 | 5.038 s | 4.411 s | 1.14x |
| LQFP64 | 21.935 s | 11.804 s | 1.86x |

Individual samples, complete digests and geometry totals are recorded in [the machine-readable benchmark](evidence/README.md#2026-10-23-render-speed-results-json). These timings compare SRC versions; they do not establish WASM-speed parity. M9's 2% change is small enough to treat cautiously given run-to-run variation.

## GPU measurement

Firefox, the gallery's existing Three.js r138, 420 x 270 WebGL canvas, identical imported reference CTC02 payload, camera, lighting, materials and triangle stream. Five warm-up frames, five rounds of 40 renders with `gl.finish()` after each round. Before and after `readPixels()` buffers have zero differing RGBA channels.

| Measurement | Baseline | Optimized |
| --- | ---: | ---: |
| Draw calls | 637 | 3 |
| Triangles | 23,454 | 23,454 |
| Median render submission and completion | 0.375 ms/frame | 0.075 ms/frame |

This controlled GPU test measures mesh draw overhead, not full-gallery frame rate. A separate 1,000-face synthetic mesh also retained identical pixels and geometry buffers while reducing 1,000 calls to one.

## Verification

The 34 focused regression checks pass, including reference WASM pcurve coefficients/evaluations on straight, curved and differently scaled synthetic patches. A garbage-collection regression proves that retained copy factories release the original curve and pole arrays while retaining exact private copies.

All **1,305/1,305** strict reference comparisons pass: 113 retired models and 32 NIST models across all nine settings. Exact checks cover 1,566 meshes, 4,065,076 retained nodes and 4,917,136 triangles. Positions and normals compare with `Object.is`, including signed zeros, under the retained-node bijection; triangle order and metadata also match. Every complete SRC result digest remains identical to the committed baseline. Source, test, tooling, viewer and reference hashes were checked against a frozen 1,396-file snapshot, including an unchanged file inventory.

All six freshly loaded browser galleries finish with **290/290 cards ready and 145/145 matching model pairs**. See the [AP242 screenshot](evidence/2026-10-23-render-speed-ap242.png); the machine-readable results include per-gallery totals.

Both final repo-owned suites pass on the same frozen source:

| Command | Total | Passed | Failed | Skipped | TODO |
| --- | ---: | ---: | ---: | ---: | ---: |
| `CAD_TEST_CONCURRENCY=4 npm run test:src` | 3,644 | 3,628 | 0 | 11 | 5 |
| `CAD_TEST_CONCURRENCY=6 npm test` | 3,672 | 3,656 | 0 | 11 | 5 |

The reference matrix and all six browser galleries were repeated after the final copy-factory retention fix. The source snapshot remains unchanged, including its file inventory. `git diff --check` and formatting checks pass.

The [portable evidence archive](evidence/README.md#2026-10-23-render-speed) contains all 54 final matrix reports, frozen source hashes, full TAP logs, paired benchmark samples and browser measurements. Its [SHA-256 index](evidence/README.md#2026-10-23-render-speed) was checked against every archived file. The benchmark and matrix verification scripts are included with the evidence.
