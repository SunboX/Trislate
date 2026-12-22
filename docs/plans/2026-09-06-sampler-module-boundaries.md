# Sampler module boundaries

Settled sampler modules were split by responsibility while preserving public imports and all numerical function bodies. Each set of extracted modules was checked for circular dependencies and parsed before replacing its original entry module.

The holed-planar extraction preserves all 82 function bodies. `samplePlanarFaceWithHoles` remains in the original entry module so reference wire-replay changes can continue independently. The original entry also re-exports its moved public helpers.

| Module | Responsibility | Lines after extraction |
| --- | --- | --- |
| `planar-loops/holed-and-compound-planar-loops.mjs` | Holed face dispatch, loop domain checks, and public exports | 338 |
| `planar-loops/compound-circular-hole-loops.mjs` | Compound outer loops with circular holes | 730 |
| `planar-loops/planar-holed-bound-sampling.mjs` | Bound sampling dispatch and circular sibling loops | 721 |
| `planar-loops/planar-hole-bound-classifiers.mjs` | Circle and cylinder companion bound classifiers | 664 |
| `planar-loops/compact-bspline-hole-loops.mjs` | Compact spline and diametric hole-bound helpers | 500 |

All 14 focused holed-planar, distinct-circle annulus, and short-arc sibling checks pass after extraction. An independent syntax-tree comparison verified every original function body was present exactly once and unchanged.

The spherical extraction preserves all 53 function bodies, including the existing public meridian helper alias. Shared mathematical and diagnostic helpers are kept together; the single-circle and closed-B-spline entry points remain in the original module.

| Module | Responsibility | Lines after extraction |
| --- | --- | --- |
| `spherical-patches/single-circle-caps.mjs` | Single-bound cap sampling and existing public exports | 820 |
| `spherical-patches/mixed-boundary-spherical-caps.mjs` | Mixed and periodic mixed cap sampling | 525 |
| `spherical-patches/shared-spherical-cap-utils.mjs` | Shared cap geometry, vector operations, and diagnostics | 423 |

All four selected spherical checks pass: two reference meridian-parameter cases, public closed-B-spline sphere caps, and a public mixed spherical B-spline cap. Public importer loading and the meridian alias export also pass.

These extractions do not change or validate the underlying sampler algorithms beyond their stated focused checks. Existing source-policy cleanup remains separate work. No file-limit threshold or exemption was introduced.

The fallback-band extraction preserves all 185 function bodies and all 12 public exports. The original 7,556-line entry module is now 151 lines. Its 16 supporting modules separate periodic frontier repair, periodic edge sampling, full-rail boundary construction, conical caps, cylinder bands, conical range computation, and polygon materialization. The largest supporting module is 767 lines. The extracted dependency graph is acyclic.

All six selected reference conical-cap, conical-band, and cylinder-companion compatibility checks pass, along with 13 of 14 focused circle-budget and open-band checks. The remaining planar half-circle assertion fails identically when a diagnostic module loader restores the complete original fallback implementation. That failure is independent of this extraction and remains assigned to the reference planar-pcurve work. No test expectation was changed.

The circular ring/count entry now contains 123 lines, with unchanged public reexports to `circular-rail-parameters.mjs` (522 lines), `surface-ring-sampling.mjs` (188), `conical-closed-rail-bands.mjs` (623), and `conical-rail-row-counts.mjs` (385). All 59 function bodies and all 34 public exports are preserved exactly. The shared `FULL_PERIOD` value remains an immutable numeric constant. All 28 focused circular-budget and sampler-utility checks pass.

All seven selected reference closed-cone, near-apex, and conical-counterbore checks pass after the circular ring/count extraction. The compatibility suite itself is now a seven-line entry importing seven domain modules and one shared helper. All 177 original test calls are preserved exactly; the largest domain module has 725 lines. Imported domain files do not use the `.test.mjs` suffix, so the repository runner still starts one worker and creates one cached reference importer for this suite. All 177 tests register, and seven selected reference checks pass through the new entry.

The edge-point access extraction preserves 31 function bodies and 22 exports: `point-overrides.mjs` is 940 lines and `edge-point-access.mjs` is 260. The periodic analytic extrusion extraction preserves 36 bodies and its public entry: `periodic-analytic-bands.mjs` is 910 lines and `periodic-analytic-boundary-utils.mjs` is 199. Three shared-edge override checks and the public reference periodic-extrusion replay check pass.

The single-planar-loop extraction preserves 42 bodies and 19 exports. Its original dispatch module is 623 lines, with cylinder companion cap helpers in a 414-line module and multi-circle connector helpers in a 548-line module. The holed-Delaunay extraction preserves another 42 bodies and five exports: its original entry is 551 lines and `planar-constraint-recovery.mjs` is 782. The ranked candidate snapshot WeakMap exists once in the recovery module. Twenty of 21 focused queue and reference planar-pcurve checks pass. The reference fine-budget face graph mismatch also occurs with both complete original planar modules restored by a diagnostic loader; its semantic investigation is separate.

The circle-meshing extraction preserves all 84 bodies and 29 exports. The original module is a 41-line compatibility reexport. Seven modules separate circular bound descriptions and budgets, edge sampling, surface and cylinder parameter segments, companion ownership, and the closed-circle budget; the largest is 694 lines. Thirty of 31 focused helper tests and five of six selected reference circle-band checks pass. The two failures (a synthetic cylinder sampler returning an empty sample and a reference separate-cylinder-band geometry mismatch) reproduce with the complete original circle-meshing module restored. Their owners were notified; assertions and numerical functions were not changed to hide them.

The geometry-bounds extraction preserves 54 function bodies, all 13 variable initializers, four shared WeakMap caches, and all 34 public exports. The entry is 496 lines; separate torus bounds, curve bounds, B-spline bounds, shared utilities, and internal state modules contain at most 519 lines. All 31 focused cache/performance, placement, planar-gap, and public default-budget checks pass.

This round reduced nine original oversized files below the unchanged 1,000-line cap. Production extraction preserved 533 function bodies, and the test extraction preserved 177 complete test calls. Any subsequent semantic fixes by parallel owners are distinct from these mechanical changes.

The tangential-deflection entry was subsequently reduced from 1,424 to 738 lines. Working-coordinate evaluation, deflection metrics, and reference derivative-state helpers occupy separate modules of 240, 259, and 207 lines. All 26 numerical function bodies and 19 public exports are preserved; eight focused reference sampling and unit-conversion tests pass.

NURBS classifier range helpers were also separated from the reference seed module, reducing that entry to 910 lines. Source inspection during this extraction exposed unsupported periodic endpoint adjustment. Its separate reference-derived correction and compiled diagnostic regressions are documented in `2026-09-06-reference-svd-and-range-clipping.md`; this semantic change is not presented as behavior-preserving extraction.

Bounding-gap cache keys and transferred curve parameter helpers now occupy 156- and 69-line modules. Their former entry is 981 lines. All 37 original function bodies remain exact, and all 18 focused projection, cache, and public bounding-budget tests pass. No cache instance was duplicated.

Replay state export helpers now occupy `replay-state-export.mjs` (86 lines), while `04-collect-replay-cavity-loop-edges.mjs` remains the 931-line allocation and cavity entry. All 22 original bodies and all public exports are retained. All 19 focused link-index, packed-map, and reference frontier checks pass. One source-layout performance assertion now reads the attachment helpers through their new module end; its allocation-pattern assertions are unchanged.
