# Exact reference parity for the historical gallery and NIST models

All 145 models pass all nine settings with raw IEEE equality: **1,305 exact comparisons, zero failures**. This includes all 113 retired models and all three NIST galleries. The reference is the unchanged baseline WebAssembly importer in `dist/`. Fresh matrix 219 includes the final physical-pole repair established from reference tracing. Both full regression suites completed with exit code 0 and no failures or cancellations.

| Gallery | Models | Settings | Exact passes |
| --- | ---: | ---: | ---: |
| Retired group B | 74 | 9 | 666 |
| Retired group S | 30 | 9 | 270 |
| Retired group M | 9 | 9 | 81 |
| NIST AP203 geometry only | 11 | 9 | 99 |
| NIST AP203 with PMI | 5 | 9 | 45 |
| NIST AP242 with PMI | 16 | 9 | 144 |
| Total | 145 | 9 | 1,305 |

The settings are default parameters; angular deflection 0.37; absolute deflection 0.03 with angle 0.6; inch; foot; centimeter; meter; bounding-box ratio 0.002 with angle 0.25; and absolute deflection 0.1 with angle 1.

## What matches

All 54 reports are complete and contain every expected model and source-result digest. Success state, ordered hierarchy, mesh names/colors, complete face spans, retained nodes, triangle counts, oriented connectivity and triangle order agree. `--strict-render --exact-attributes` requires `Object.is` for every raw position and normal scalar under a complete retained-node bijection, including the sign of zero. Vertex-buffer order may differ; ordered triangle corners must agree under that bijection. This is not a claim of byte-identical JSON serialization.

Across 1,566 meshes, 4,065,076 retained nodes and 4,917,136 triangles:

| Diagnostic | Differences |
| --- | ---: |
| Raw position scalars | 0 |
| Raw normal scalars | 0 |
| Position signed zeros | 0 |
| Normal signed zeros | 0 |
| Float32 position scalars | 0 |
| Float32 normal scalars | 0 |
| Ordered triangles | 0 |

Maximum raw position and normal distances are both 0. All six browser galleries were freshly reloaded after the final repair: 145 matching summaries, 290 ready cards, with representative paired renders inspected. Browser metrics supplement the raw buffer audit.

## Geometry corrections

Each replacement followed an observed first divergence and the corresponding reference code or diagnostics:

- Preserve STEP signed coordinates and 3D point identity/translation behavior. Compute indexed triangulation normals before occurrence transformation and final face reversal, retaining reference zero signs.
- Retain working-coordinate vertex and sample provenance through source-unit conversion, cloned mesh jobs, spherical poles, generated cone apices, revolution line splits and toroidal meridians. Reference curve tessellation uses vertex position for physical endpoints; repeated divide/multiply conversion is observable. Missing seam repair creates spherical pole vertices at the original singular latitude before later pcurve range copies; retain that physical coordinate independently of the copied tessellation parameter.
- Replay shell assembly edge-copy chronology, separating projection-stage intervals from final edge range copy tessellation intervals. Preserve physical split vertices across circular period normalization and cutting-line parameters before later pcurve endpoint evaluation.
- Bound cylindrical supports using the actual forward-wire projection cache. Compare Isocurve projection distances in reference arithmetic order, construct spherical meridian frames through orthonormal frame's cross-cross operations, and use the unrestricted spherical adaptor range for surface parameter subdivision.
- Distinguish direct B-spline curve point evaluation from bounded edge curve adaptor point evaluation where reference seam amplification and midpoint insertion use different paths. Preserve registration-time evaluation UVs before range normalization.
- Reproduce musl tangent arithmetic used by reference quasi-angular circular conversion, including polynomial coefficients, argument reduction and compensated reciprocal. Compare reference rational weights over varied circular spans.

These rules derive from geometry, topology, tolerances and reference transfer chronology. They do not select behavior by model name, fixture identifier, topology fingerprint, target count or triangle template. Detailed first-divergence evidence and algorithm details are recorded in [the progress log](2026-10-23-expanded-reference-parity-progress.md). Earlier strict-render results from matrix 91 remain historical evidence; the raw-double result above comes entirely from the fresh frozen matrix 219.

## Verification evidence

The [Git archive and checksum index](evidence/README.md#2026-10-23-raw-reference-parity-219) contain all 54 reports, source and comparison hashes, complete test logs and six browser screenshots. Follow the recovery instructions there to extract the files into a temporary directory. The report names below identify entries in that archive.

- Combined exact matrix: [raw-matrix-summary-219.json](evidence/README.md#2026-10-23-raw-reference-parity-219), linking all 54 reports and their hashes.
- Frozen production/tool/reference hashes: [source-snapshot-219.json](evidence/README.md#2026-10-23-raw-reference-parity-219). Every hash was independently rechecked after matrix completion. Stable dist JS SHA256: `0e9aa28199ebf6a839d1c8fabc953d611dc38d1ed9552ffce844af15dda33d5f`.
- Focused raw/reference, closed-circle and closed-spline guards: 23 passed, 0 failed. [Raw and circle log](evidence/README.md#2026-10-23-raw-reference-parity-219), [spline log](evidence/README.md#2026-10-23-raw-reference-parity-219). These include regular and cloned mesh-job execution. Existing varied cone, normal-orientation and quasi-angular guards remain in the full suites.
- Generic implementation guard: 4 passed. [Complete log](evidence/README.md#2026-10-23-raw-reference-parity-219).
- Browser evidence: [all-six-gallery summary](evidence/README.md#2026-10-23-raw-reference-parity-219); screenshots `~/.firefox-devtools-mcp/output/browser-*-raw219.png`.
- All 51 changed JavaScript files pass Prettier; every changed `.mjs` file is below 1,000 lines. `git diff --check` passes.
- Both final full suites 219 completed with exit code 0, no failures and no cancellations. Earlier interrupted or failing runs are not used as completion evidence.

Diagnostic WASM was rebuilt successfully before final verification. No reference production geometry algorithm or stable dist bundle was modified for this raw-double continuation. No production behavior changed during the final matrix or regression runs.

| Command | Tests | Passed | Failed | Skipped | TODO |
| --- | ---: | ---: | ---: | ---: | ---: |
| `npm run test:src` | 3,621 | 3,605 | 0 | 11 | 5 |
| `npm test` | 3,649 | 3,633 | 0 | 11 | 5 |

Full logs: [source suite](evidence/README.md#2026-10-23-raw-reference-parity-219) and [consolidated suite](evidence/README.md#2026-10-23-raw-reference-parity-219). Both used concurrency 8; the matrix summary records all final counts and commands. No production code changed after the passing frozen matrix.
