# STEP import performance in 0.0.76

Status: committed on main on 2026-12-10. The goal is unchanged: SRC should import at least as fast as the shipped WASM build in Chrome, with identical public results except where WASM is demonstrably wrong. This document records what 0.0.76 changed, how it was measured, what was rejected and where to continue. The tools and the workflow are described in [performance-tooling.md](../performance-tooling.md).

## Output parity

Every change in 0.0.76 keeps the complete public result of all 233 gallery STEP models under three parameter sets bit-identical to 0.0.75. `npm run perf:digest -- compare tools/perf/reference-digests.json <candidate>` reports `compared 699, differing 0`. Those results match the shipped WASM on 228 of 233 models. The other five keep the source-correct output: steptools-ap203 `filler`, `piston`, `socks`, `st203-bapl` and `tork`, as documented in [the 0.0.75 notes](2026-12-10-step-import-0.0.75.md).

## What changed in SRC

The work ran in six rounds of parallel agents, each in its own area. Every patch was merged only after it passed the digest check and the headless Chrome bench. Grouped by area:

- **STEP reading.** The record reader works from a reusable context, and transfer uses scalar paths instead of temporary records (`record-reader`, `transfer-scalar-path-equivalence`).
- **Topology and wire healing.**
    - Planar healing paths avoid closures and per-call arrays.
    - Wire tolerance updates measure each vertex tolerance once against working geometry, and flat compaction and the face checker share their work.
    - Shared B-spline wire healing publishes its result once per wire.
    - Curved wire healing keeps a ring of the last eight 2D curve point evaluation results instead of a growing hash table. The memo is pure, because point evaluation depends only on the pcurve, the range and the parameter.
    - `StepGeometryScope.descriptorOwner` remembers its last positive answer, because the owned set only grows during a scope.
- **Analytic geometry.** Edge and pcurve preparation reuses scale-independent inputs, straight pcurves have a dedicated equivalent path, and the owner evaluation fields are packed.
- **B-spline evaluation.**
    - Span state and surface evaluation live in packed typed arrays.
    - Point writers fill caller-owned outputs.
    - Control-geometry scratch storage is reused.
- **Pcurve projection.**
    - The working-curve lattice is shared between owners of the same curve.
    - Projection derivatives are packed.
    - Iso-curve continuation is prepared once.
    - Derived-support workspace keys are cached.

    In Node this cut total allocation by about 2%. Allocation in the tork projection subtree fell by 20% and its CPU time by about 7%. The JS surface distance search is already about twice as fast as the comparison build, and the whole JS projection subtree costs about as much as reference curve projection onto a surface.

- **mesh repair edge amplification.** Owner sampling inputs are reused across faces with the same settings, and replay storage is batched.
- **Delaunay refinement and polygons.**
    - The UV node registry and pair keys use numeric storage, and polygon lattices are cached.
    - Element-domain history and the domain-loop classifier avoid repeated walks.
    - The deflection-control pass and the minimum-size check for refinement candidates now use flat triangle views (`refinement/candidate-walk.mjs`, `refinement/min-size-rejection.mjs`). On socks this round was −23% in Node.
    - Dense circumcircle cells get a lazily built sub-grid index for small circles. It reproduces reference circumcircle lookup order and purge history exactly; on socks it is 8% faster in Chrome.
- **Settings.** Mesh settings and periodic seam settings are resolved once per face instead of per edge.

New tests compare each fast path with an independent reference of the old behaviour, including -0, NaN, infinities and ordering. Their names are generic, for example `test/src/mesh/reference-circle-subgrid-selection.test.mjs`, `recent-parameter-uvs.test.mjs` and `descriptor-owner-memo.test.mjs`.

The previously unused `parameter-uv-table.mjs` was removed.

## Timings

Warm imports in headless Chrome 158, measured on 2026-12-10. Each value is the median ms per import over 5 rounds. 0.0.75 is commit 6ebeb859 and 0.0.76 is this commit; WASM is the shipped `dist/comparison.wasm`.

| Model                           |    0.0.75 |    0.0.76 |     WASM | 0.0.76 / WASM |
| ------------------------------- | --------: | --------: | -------: | ------------: |
| steptools-ap203/tork            |      1629 |      1598 |      710 |          2.25 |
| pcb-components/LQFP64           |      1455 |      1456 |     1401 |          1.04 |
| steptools-ap203/jack_in_the_box |      1816 |      1520 |     1201 |          1.27 |
| steptools-ap203/nasty_cheese    |       917 |       892 |      627 |          1.42 |
| steptools-ap203/unterlaf        |       655 |       651 |      325 |          2.00 |
| steptools-ap203/socks           |      1172 |       622 |      602 |          1.03 |
| steptools-ap203/rear            |      2751 |      2741 |     2237 |          1.23 |
| pcb-components/ESP_12           |       762 |       755 |     1012 |          0.75 |
| pcb-components/0603             |        37 |        42 |       24 |          1.71 |
| **Total**                       | **11194** | **10276** | **8139** |      **1.26** |

Over these nine models, 0.0.76 is 8.2% faster than 0.0.75 in total. The models dominated by Delaunay refinement and wire healing improved most: socks by 47% and jack_in_the_box by 16%. ESP_12 is faster than WASM, and LQFP64 and socks are within 4% of it.

Imports of `tork` and `unterlaf` still take about twice as long as in WASM. On `tork`, meshing the faces whose oriented references WASM drops accounts for some of this difference. The `unterlaf` model relies heavily on analytic surfaces.

A run of the six heaviest models against integ12, the state of the main checkout before round 6 was merged, gave 7210 → 6797 ms (−5.7%). In that run tork went from 1693 to 1585, nasty_cheese from 971 to 866 and socks from 685 to 618 ms. Medians vary by about ±4% between runs; compare columns within one run only.

Cold start in a fresh worker (median ms over 5 rounds, `Cache-Control: no-store`):

| Model                        | Engine | load |  first | load+first | second |
| ---------------------------- | ------ | ---: | -----: | ---------: | -----: |
| pcb-components/0603          | 0.0.75 | 42.7 |  125.8 |      168.5 |   53.2 |
| pcb-components/0603          | 0.0.76 | 35.8 |  125.6 |      161.3 |   52.3 |
| pcb-components/0603          | WASM   | 20.1 |  115.5 |      138.3 |   40.0 |
| pcb-components/LQFP64        | 0.0.75 | 34.0 | 1656.4 |     1690.4 | 1410.7 |
| pcb-components/LQFP64        | 0.0.76 | 35.0 | 1645.1 |     1681.7 | 1372.6 |
| pcb-components/LQFP64        | WASM   | 17.7 | 1730.6 |     1748.3 | 1402.0 |
| steptools-ap203/nasty_cheese | 0.0.75 | 34.5 | 1142.3 |     1176.8 | 1003.5 |
| steptools-ap203/nasty_cheese | 0.0.76 | 35.7 | 1066.0 |     1103.0 |  924.7 |
| steptools-ap203/nasty_cheese | WASM   | 18.3 |  813.3 |      831.6 |  626.3 |

On LQFP64, SRC's first import in a fresh worker is already faster than WASM's. On small models such as 0603, SRC is still about 10 ms slower on the first import and about 16 ms slower to load than WASM.

Node 22 (diagnostic only; see the Chrome table above). Allocation is from `npm run perf:alloc`: MB allocated per warm import, collected objects included. Timing is from `npm run perf:pair`: 3 alternating rounds with a 1 MB semi-space, median ms.

| Model                           | MB 0.0.75 | MB 0.0.76 | MB change | ms 0.0.75 | ms 0.0.76 |  ms change |
| ------------------------------- | --------: | --------: | --------: | --------: | --------: | ---------: |
| steptools-ap203/tork            |      3156 |      2522 |      −20% |      2918 |      2754 |      −5.6% |
| pcb-components/LQFP64           |      3045 |      2523 |      −17% |      2622 |      2434 |      −7.2% |
| steptools-ap203/jack_in_the_box |      2687 |      2045 |      −24% |      2976 |      2231 |     −25.0% |
| steptools-ap203/socks           |      1649 |       960 |      −42% |      1685 |       940 |     −44.2% |
| steptools-ap203/unterlaf        |      1640 |      1476 |      −10% |      1387 |      1118 |     −19.4% |
| **Total**                       | **12177** |  **9527** |  **−22%** | **11589** |  **9479** | **−18.2%** |

In Node the gains on tork, LQFP64 and unterlaf are larger than in Chrome. The Chrome table is the one that counts.

## Final checks

- **Parity digest.** `npm run perf:digest` on the committed tree: `compared 699, differing 0`.
- **Test suite.** `CAD_TEST_CONCURRENCY=4 npm test`: 6633 tests, 6618 passed, 0 failed, 12 skipped, 3 todo.
- **Gallery.** All eight gallery pages loaded in headless Chrome with every card ready: 466 cards, 0 errors.

## How the numbers were measured

- **Warm Chrome.** `npm run bench:headless -- bench` in a private headless Chrome, with one dedicated worker per engine and round, the engine order rotating, one warm-up import and two timed imports per round, 5 rounds. The table shows medians per model. Medians vary by about ±3% between runs.
- **Cold Chrome.** `bench:headless cold`: a fresh worker per measurement, with `Cache-Control: no-store`.
- **Profiles.** Profiles come from the precise CDP sampler (`bench:headless profile`), not from the page's JS Self-Profiling summary. That summary overstates small hot functions and charges GC to them. In the precise profile GC is about 5% of main-thread time.

## Where the remaining time goes (tork, Chrome, precise profile)

The import splits roughly into:

- topology and wire publication: about 43%;
- face sampling: about 45%.

These parts overlap:

- **Pcurve projection.** About 27%.
- **B-spline shared-wire healing.** About 16% of the profile, which is about 26% of the import. It runs three times, once in each of three contexts:
    - the mesh repair checker snapshot: 4.2%;
    - trim-control replay during meshing: 7.9%. About 4.3% of that is the final curve tessellation resample.
    - B-spline pcurve UV bounds: 3.4%.

    Reference runs wire repair once per wire. This is the largest redundancy found.

- **Trim-control replay.** About 20%. Wire replay is 8.6% and B-spline face refinement 7.9%.
- **Final edge discretization.** About 4%. Tangential deflection sampling accounts for 2.3% and owner splits 1.7%.

On tork, 1780 of 4215 curve sampling calls and 719 owner-split calls repeat an earlier call with identical inputs. Reference edge discretization tessellates each edge once.

- On jack_in_the_box, `insertReplayPoint` (Delaunay) is about 34% of the import. Per import it makes 92K insertions, 1.53M `ensureLink` calls and 2.8M pair-table finds.
- On LQFP64, shared-wire healing is 9.1% and `updateWireTolerances` 2.1%.

## Rejected or unproven in this round (do not repeat without a new idea)

- **Pcurve copy factory `create()` rewrite.** −4% in Node, +15% on tork in Chrome, caused by V8 inlining shifts (bisected over hunk bundles). Reverted.
- **Memo of edge validation results** (`measureSharedParameterPcurveTolerance`). Two thirds of the tork calls repeat with value-identical inputs. The memo was digest-clean and hit exactly as expected:
    - keyed with `createExactDataTupleKey`, the key cost more than the measurements it saved;
    - with a snapshot comparator, tork was 7–8% slower in Chrome even though its self profile improved.

    Dropped. A version that could work needs a comparison much cheaper than the measurement itself (about 9 µs), for example a provenance token from `PcurveCopyFactory` for unmodified copies.

- **Lazy `pcurveKey` in `snapshotLackingPcurveTolerances`** (`wire-publication.mjs`). It saves about 3% on tork and 4% on LQFP64 in Chrome, but it is not proven safe:
    - the snapshot pcurves are neither frozen nor scope-owned;
    - a test requires detection of later mutation.

    It needs either an audit showing that the replay never writes those objects, or deep-frozen projected copies.

- **Sharing healing results between the mesh repair snapshot and the original graph** (round 3 "once"). Only −0.65% allocation, because the first-use caches (walk states, endpoint seeds, evaluator contexts) move to the final resample. Keep those caches keyed by physical edge and surface, not by topology identity, before you try again.
- **V8 compile hints for the bundle.** They move compile time from the first import into load, with no net change in load+first.
- **Earlier dead ends,** listed in the 0.0.73–0.0.75 notes and the memory notes:
    - private-field stamping of UV arrays;
    - scope-lifetime weak provenance tables;
    - seam-anchor memo without a state proof;
    - small Float64Array scratch buffers;
    - per-element descriptor reads in `exact-data-key.mjs`, which the tests require.

## Next steps, ordered by expected gain

1. **Run topology repair once per wire.** Heal the original graph first and let the mesh repair checker and the UV-bounds pass read the healed state through the snapshot's `copies` map, or the other way round. This needs a correspondence between the copied topologies and caches keyed by physical geometry. Expected: 3–7% of the tork import, more on B-spline-heavy models.
2. **Discretize each physical edge once.** Memoize the parameters and 3D points per (owned curve, oriented range, tangential settings read set, owner-evaluation identities) and evaluate only the UVs per face. The sampling report lists the settings used to determine B-spline parameters.
    - `lengthUnitScale`, `supportTransform`, `workingSurfaceTransform`, `workingLinearDeflection`, `workingDeflectionSource`, `linearDeflection`, `angularDeflection`, `workingLengthScale`, `workingMinimumCurveLength`, `workingMinimumCurveLengthSource`, `minimumCurveLength`;
    - options `minimumPointCount`, `parameterTolerance` and `refineIntervals`.

    Expected: about 1–2%. Use flat number arrays and avoid new polymorphic call sites (see the rejected memo above).

3. **Skip the unplaced override build for non-identity placements** (`core.mjs`). It has no reference counterpart. The comparison build meshes each face once under its first placement. Expected: about 3% on assemblies.
4. **Delaunay core** (jack_in_the_box):
    - replace the links `Map` churn (44.5 MB per import) with an insertion-ordered log with tombstones that keeps Map iteration semantics under mutation;
    - make `deletedLinkIds` a ring buffer (`shift()` costs about 59 ms of self time; reference list head removal);
    - store `NodePairTable` as an interleaved stride-3 Int32Array (one cache line per probe);
    - make the scalar `selectTriangleIds` allocation-free with `copyWithin` instead of `splice`.
5. **Projection:**
    - merge the two scaled copies of the same surface;
    - Cache repeated point-to-surface extrema search calls (322 of 3734 repeat on tork, which needs a span-history proof);
    - share lattices for periodic curves;
    - make the `c2ProjectionAttempts` allocation smaller.
6. **Smaller items:**
    - B-spline sampling parameter cache on curve identity, range, settings and options (about 1%);
    - `getOwnPropertyNames` for snapshot record keys;
    - one loop instead of per-edge closures and 13 maps in `buildEdgeOwnerSamplingInputs`;
    - remove the dead `PcurveRailSampling.shouldUseTangentialEvaluation` (it always returns false);
    - a write-into-scratch entry point for `evaluateControlPoint` (46 MB per jack import), `evaluateNode` (30 MB) and `collectDeflectionRefinementCandidates` (33 MB).
7. **Torus:** `TorusRangeReplay.resolveInteriorUvs` could use `refinement/domain-loop-classifier.mjs` instead of its own point-in-polygon tests, which are about 1.5% of jack.

## Data kept for the next session

- `tools/perf/reference-digests.json`: the exact-output reference, with 699 entries.
- The tools in `tools/perf/` and `tools/browser-bench/`, with their tests in `test/src/tools/`.
- Profiles and agent work copies lived in a temporary scratch directory and are not kept. Regenerate profiles with `npm run bench:headless -- profile...` and `npm run perf:profile`. Use a matching loader and WebAssembly binary for the reference comparison.
