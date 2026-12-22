# Surface extrema and projected pcurve performance

Local library version: **0.0.38**. No release or upload was performed.

The subsequent work on the remaining slow models is recorded in [Replay and iso projection performance](2026-10-22-replay-iso-performance.md). Measurements and verification below describe this earlier stage.

## Scope and references

The comparison galleries use the same default importer parameters (`null`) for both engines. This change preserves those parameters,
meshing tolerances, surface evaluation arithmetic, topology, retained nodes, normals and ordered triangles.

The optimizations preserve these evaluation and storage rules.

- Surface sampling grid construction retains its point grid and two-dimensional array storage between target projections. The JS implementation now retains
  contiguous point/edge/face workspaces in its existing operation-scoped surface context. Edge and face ownership aliases, tie comparisons,
  seed order and the extrusion/revolution maximum pass remain unchanged. Nested evaluations receive independent scratch storage.
- B-spline surface patch cache evaluates tensor-product polynomials in a fixed order. Distance-only probes now compute only the point component of the
  existing derivative evaluator. They retain its reciprocal parameter normalization and rational conversion, including the separate boundary
  local second derivative evaluation path. Actual Newton solves still evaluate the complete derivatives. One exact intermediate polynomial row can be reused within a span.
- Missing pcurve construction installs generated curves with edge geometry update. The JS importer previously regenerated equivalent
  pcurves across bounds, tolerance and mesh consumers. A synchronous operation cache now shares exact reconstructions while returning independent
  copies, including hidden endpoint probes and frozen-array descriptors. Keys include the complete curve/support descriptors and the working
  scale, precision, direction and endpoint-seed inputs. Diagnostic callbacks bypass the cache; no cache scope survives an asynchronous boundary.
- Pcurve approximation calls line fitting before dense projection. JS now follows that early return and retains rejected endpoint state for the fallback. Nonperiodic supports project only their two endpoints; periodic supports additionally project the two interior probes. Three generated trims at distinct working scales match the compiled reference diagnostic and verify that the accepted straight path performs only two global projections.
- Shared owner tessellations repeatedly contribute existing ordered edge parameters. Binary lookup replaces the previous linear duplicate scan,
  preserving its tolerance, stored representative and ordering. The non-finite fallback retains its original behavior.

The grids and caches contain runtime input data only. There are no model identifiers, topology fingerprints, target mesh counts, stored UV tables,
triangle templates, per-model switches, or changed refinement budgets.

## Measurement

The existing gallery audit now reports `importTimings.wasmMs`, `importTimings.srcMs`, and a complete `sourceDigest` separately from its
combined import/comparison time. This keeps geometry-audit work out of the individual importer timings.

First-pass browser observations from the two requested full galleries (before the final reference straight-pcurve fast path):

| Model | SRC before | SRC after | WASM after |
| --- | ---: | ---: | ---: |
| bull | 6.97 s | 1.42 s | 77 ms |
| rear | 41.69 s | 18.56 s | 3.14 s |

Both galleries completed: **68/68 PCB cards** and **108/108 AP203 cards**, with no reported face-level mismatches.

Three final alternating fresh-process runs measured a `bull` median of 11.634 s before and 1.807 s after (6.44 times faster), with identical complete-result digests.

Additional Node measurements identified substantial reductions for the larger spline workloads. The first direct measurements changed
`LQFP64` from 141.4 s to 44.6 s and `ESP_12` from 36.4 s to approximately 13 s. The dense-edge follow-up changed `nasty_cheese` from
25.7 s in a fresh profile to 11.4 s with binary lookup, retaining the exact complete-result digest.

These runs shared the machine with verification processes. They are measured observations, not a guarantee of uniform speedup.
In particular, the earlier paired fresh-process `jack_in_the_box` runs remained around 30–35 seconds, with the optimized median approximately 5% slower. The final reference audit still measured 32.7 s for this triangulation-heavy model.
Its profile is dominated by triangulation, replay-state copying and garbage collection; the new pcurve cache accounts for only about 24 ms of
profile self time. The objective of matching WASM time for every input **has not been reached**.

## Verification

- Complete strict-render reference audit: **88/88 models passed**, with all complete serialized result digests unchanged from the initial checkout.
  The audit includes hierarchy, metadata, face spans, unused retained nodes, Float32 positions/normals and ordered triangle connectivity.
- A separate final exact-digest pass passed **88/88 models**, including the dense-edge optimization. The final strict audit includes every optimization; combined observed SRC import time fell from 735.5 s to 345.1 s (53% less time). Per-model measurements and digests are in `2026-10-22-reference-extrema-performance-results.json`.
- 108 generated extrema comparisons against the preceding implementation retained every solution and distance exactly.
- 96 focused tests passed for extrema grids, exact point arithmetic, surface evaluator scopes, generated-pcurve reuse, parameter lookup,
  worker scheduling and the strengthened reference audit. Additional reference controls passed across changed units and deflections.
- The former test that searched for private extrema helper names now verifies actual grid reuse across different projection targets.
- `CAD_TEST_CONCURRENCY=6 npm run test:src` completed successfully: **3,273 passed, 0 failed, 11 skipped, 5 TODO** (3,289 total; 1,822.6 seconds). The final 96-test focused run also passed, including the last straight-pcurve and cache-ownership changes.

The commands below apply the same procedure to generated scenes. The reported measurements used the [archived inputs](evidence/README.md#retired-step-inputs-and-tests).

```sh
node tools/audit-gallery-reference-parity.mjs --strict-render --output /tmp/gallery-reference-parity.json
node tools/profile-src-import.mjs test/testfiles/step-scenes/gear.step
npm run test:src
```
