# STEP import performance and reference parity

The comparison uses the shipped WebAssembly build with SHA-256 `17ba02892034c843a66c448732be49dae95a29d3c08fc5f5805c792f84de1f27`. Each importer receives the same STEP bytes, length unit, and angular and linear deflections. The warm-import benchmark times the public reader through the return of the complete result. Page timings also include worker startup and scene publication.

The measurements below describe the recorded builds. Current SRC timings include every oriented face occurrence and the physical dimensions of rectangular extrusion trims. On affected models the shipped WASM can return fewer faces or a shorter extrusion for the same input. [Oriented face verification](2026-11-19-oriented-step-face-references.md) · [Extrusion verification](2026-11-19-step-extrusion-and-wire-reference.md)

## Changes under verification

- To detect wire self-intersections, the importer bounds each stored pcurve before checking nonadjacent pairs. SRC now uses those bounds and replaces the two shape entries after splitting an edge. Original intersector calls confirmed that 5,766 of 5,898 candidate pairs on one spline-heavy import had disjoint boxes and produced no intersection.
- The B-spline projector carries the original endpoint search into both isoparametric branches. The approximation station count observes the strict knot comparison. Forty-eight generated trimmed curves reproduced the reference control points, including a parameter immediately below an interior knot.
- Occurrence bounds consume the working shape when available. A transfer-owned planar pcurve retains its measured tolerance for the same physical owner, parameter interval and unit scale. A composed cylindrical pcurve uses its existing placement through the ellipse adaptor. That placement survives both traversals of a seam.
- The face range splitter and vertex classifier share the adjusted U and V range. Curve and surface evaluators reuse the first-axis coefficients across the second axis. Indexed publication generates the normals from the completed triangles. These changes preserve the original evaluation order for values that reach the result.
- Mesh repair uses physical edge and vertex incidence to revisit affected owners. Writable diagnostic callbacks and caller-supplied mesh jobs retain independent state.
- The STEP reader can retain indexed local mesh coordinates until it applies the assembly occurrence transform for export. Standalone meshing still supplies its own placed arrays.

## Measurements

The initial comparison of the parsing, projection, bounds and incidence changes covered 233 gallery inputs in three rotated Chromium rounds. The sum of per-model warm medians was 65.235 seconds at the previous checkpoint, 63.515 seconds with those initial changes and 31.876 seconds in shipping WASM. The figures describe an intermediate build on a shared machine. The later spline, intersection, ellipse and publication changes require a new whole-gallery measurement.

The next whole-gallery run used the same 233 original inputs, the stock WASM and two immutable SRC builds in a single Chromium worker. Each input received one warmup and three measured imports per engine with rotated execution order. The ordered result, including signed zeros, was checked after each import. The sum of per-model medians fell from 71.706 to 62.349 seconds. Shipping WASM took 33.369 seconds during the same run. SRC improved on 219 models and matched or beat WASM on 28. Browser wall time varies with other activity on this machine.

| Gallery | Models | Previous JS (s) | Updated JS (s) | WASM (s) | JS at least as fast as WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 34 | 10.798 | 8.972 | 6.031 | 8 |
| steptools-ap203 | 54 | 34.852 | 30.633 | 15.084 | 7 |
| Retired group B | 74 | 1.791 | 1.609 | 0.825 | 8 |
| Retired group S | 30 | 1.696 | 1.445 | 0.722 | 0 |
| Retired group M | 9 | 2.596 | 2.101 | 0.797 | 0 |
| nist-pmi-ap203-geometry-only | 11 | 6.140 | 5.309 | 2.187 | 0 |
| nist-pmi-ap203-with-pmi | 5 | 3.356 | 3.044 | 1.703 | 1 |
| nist-pmi-ap242-with-pmi | 16 | 10.477 | 9.236 | 6.021 | 4 |

The corresponding CPU capture sampled 233 warmed public reads. The reference call and both JS calls produced identical ordered results for each input, including 9,900,900 numbers and 250,550 negative zeros per pass. Per-face tessellation accounted for 47.9% of the 108,851 samples, topology and connected-shell healing for 22.6%, and bounds and meshing parameters for 12.1%. The sampled shared module was `5962b667fb57d7e959766065c65d2b991c180e70a33d3b89027e53b3a714212c`.

The experimental nested-worker pool reduced latency for some large standalone inputs. In a comparison over all eight actual galleries, total page time rose from 44.1 to 53.8 seconds. The default importer continues to use the existing worker arrangement.

## Current reader with the authored geometry corrections

Version 0.0.61 retains the ordinary STEP reader's treatment of oriented face occurrences, physical extrusion lengths, and closed spline trims. Earlier timings in this document used builds that omitted some of that geometry. The comparison below starts with the corrected reader, shared module `175353303e11`, and measures it against the updated module `d72e8691f6ef` and shipping WASM on the same original bytes. [Oriented faces](2026-11-19-oriented-step-face-references.md) · [Extrusion units and construction wires](2026-11-19-step-extrusion-and-wire-reference.md) · [Closed spline trims and reference views](2026-11-19-step-wireframe-reference-views.md)

Each public reader imported each of the 233 files once to warm up, followed by three timed reads in rotated order in Chromium. The table sums per-model medians. The updated reader was as fast as or faster than the previous JS reader on 166 models and as fast as or faster than WASM on 32. All three complete rounds favored the updated JS reader. The shared host was running other work during these measurements.

| Gallery | Models | Previous corrected JS (s) | Updated JS (s) | WASM (s) |
| --- | ---: | ---: | ---: | ---: |
| PCB components | 34 | 8.493 | 8.210 | 5.792 |
| STEP Tools AP203 | 54 | 30.101 | 29.705 | 14.582 |
| Retired group B | 74 | 1.572 | 1.503 | 0.820 |
| Retired group S | 30 | 1.422 | 1.362 | 0.716 |
| Retired group M | 9 | 2.271 | 2.212 | 0.800 |
| NIST AP203 geometry only | 11 | 5.205 | 5.174 | 2.202 |
| NIST AP203 with PMI | 5 | 2.772 | 2.832 | 1.656 |
| NIST AP242 with PMI | 16 | 8.219 | 8.319 | 5.763 |
| **All eight** | **233** | **60.055** | **59.317** | **32.331** |

The JavaScript outputs matched their previous corrected results for all 233 files, including ordered metadata, positions, normals, triangle indices and signed zeros. On 228 files they also matched shipping WASM. On the five remaining files the source geometry establishes an independent reason for the difference. The original input files retained their hashes.

| STEP Tools input | Corrected JS triangles | Shipping WASM triangles | Geometry represented by JS |
| --- | ---: | ---: | --- |
| filler | 2,172 | 1,920 | All 19 faces of the closed solid |
| piston | 10,778 | 4,905 | All 66 faces of the solid |
| socks | 76,600 | 76,032 | A 0.6-inch sweep measuring 15.24 mm |
| st203-bapl | 26,462 | 15,595 | The closed spline trims and curved rim |
| tork | 23,768 | 11,571 | Seven meshes with 529 faces |

The mesher now carries registered nodes and triangle ownership through consecutive deflection passes. Empty fixed-edge sets require no edge-key construction, and ordinary natural B-spline refinement avoids allocating diagnostic snapshots. The planar face transfer prepares intersection and wire data when the corresponding reference step consumes them. The periodic cylinder transfer reuses cut parameters and the repaired working curves owned by the same face operation. [Cut parameters](periodic-donor-cut-parameters.md) · [Working curves](periodic-donor-working-wires.md)

All eight original gallery URLs were checked in Chromium at desktop and compact sizes. For both engines the orbit cameras and every physical viewport pixel matched the preceding corrected build across all 233 files. The two layouts covered 181,653,790 pixels per engine. Against WASM, 229 default views matched. The four visible differences accounted for 47,071 desktop pixels and 71,250 compact pixels. Rotating socks exposed its corrected extrusion in 595 pixels in one view and 672 in another. All five corrected models differed visibly from WASM in at least one rotated view.

The 35 calibrated views were also rendered. At original resolution every displayed SRC reference image matched its own live rendered canvas, covering 144,918,620 pixels. The five sets of original Autodesk reference images retained their file hashes. These images use their own material and lighting settings.

Two larger timing increases from the 233-model run were retested with four independently created worker groups. Over 16 paired observations, turbine took 1,403.9 ms in the updated reader, 1,407.1 ms before the update and 1,481.9 ms in WASM. NIST FTC10 AP242 e2 took 939.1, 944.2 and 450.5 ms respectively. The initial slowdowns did not repeat. All 224 warm and measured results in this test matched the shipping WASM.

## Reference curve transfer and cylindrical frontiers

The subsequent shared module `04f8ceedf6fe` retains the complete corrected result on all 233 original inputs. Each comparison checks field order, positions, normals and triangle indices, including the sign of zero. The same 228 results match shipping WASM. All 46 focused checks passed on the combined changes.

The cylinder and cone samplers already returned the physical wire frontier before an older group of branches could run. Those branches selected layouts by edge counts, arc angles and prescribed vertex counts. Removing them preserved the results across 9,762 cylindrical and 1,793 conical face visits. Eight generated sectors, each checked at three unit and deflection settings, matched the entire shipping WASM mesh. The original meshing-pass traces also agreed on all 1,225 ordered 3D points, 2D pcurve points and registered mesh-node indices.

During STEP transfer, the reader reuses the supplied pcurve's parameter interval and measured deviation within the operation that owns its source curve and supporting surface. The working units and both ends of the interval participate in reuse. Both proposed edge tolerances have the same lower bound, the linear coincidence tolerance. Matching that floor retains small intentional offsets in a supplied spline. For the strict endpoint test on a torus, the importer squares the linear tolerance using binary64 multiplication. Generated predecessor, equality and successor cases distinguish that product from the decimal literal `1e-14`.

The working cylinder can pass its validated physical edge tolerance to the bounds calculation. A caller changing the support, trim or occurrence receives a fresh evaluation. Working UV copies also check the coordinates actually copied. On a generated oblique extrusion this keeps two distinct reference stations 0.01374 inches apart after a caller changes an ordinate during the copy. [Cylinder tolerances](../../src/mesh/sampler/cylinder/validated-face.mjs) · [Working UV coordinates](../../src/mesh/sampler/geometry/working-point.mjs)

The same three-reader Chromium protocol compared this build directly with the original corrected reader. The eight-gallery sum was 58.271 s for the original JS, 57.636 s for the updated JS and 31.983 s for shipping WASM. The updated JS matched or beat the original JS on 168 of 233 files and WASM on 35. On the 228 files with identical outputs across all three engines, the totals were 50.378 s, 49.748 s and 28.992 s. These figures use fresh reads on a shared host.

| Input | Original corrected JS (ms) | Updated JS (ms) | WASM (ms) |
| --- | ---: | ---: | ---: |
| ph4m3 | 465.9 | 283.4 | 109.6 |
| nasty_cheese | 1,886.4 | 1,585.5 | 639.3 |
| jack_in_the_box | 3,048.3 | 2,914.5 | 1,321.0 |
| unterlaf | 1,914.0 | 1,806.0 | 347.4 |
| weldment_asm_solid | 1,744.4 | 1,941.9 | 1,037.6 |
| NIST CTC02 AP242 e2 | 1,261.7 | 1,447.7 | 609.3 |

The two apparent slowdowns were retested in five independent Chromium worker groups. Each group included two copies of the original JS build to measure timing variation. Ten paired observations per input balanced execution order. For weldment, median times were 1,776.1 and 1,777.2 ms for the two original copies, 1,712.3 ms for the updated reader and 1,052.0 ms for WASM. The updated reader was faster in nine of ten pairs, with a median paired improvement of 63.9 ms. For NIST CTC02 AP242 e2, the original copies took 1,163.1 and 1,151.0 ms, the updated reader took 1,141.2 ms and WASM took 623.3 ms. The median paired improvement of 4.0 ms fell within the observed timing variation. All 200 warm and measured outputs matched shipping WASM.

After the reference viewer gained optional STEP open-shell metadata, all eight original gallery URLs were checked again using the resulting public entry `fb014bffa367` and shared module `04f8ceedf6fe`. Each of the 233 ordinary public results, both cameras and every pixel of both WebGL frames and physical viewports matched the previous corrected build at desktop and compact widths. Compared with shipping WASM, 228 complete results, 229 default images and 231 default camera pairs matched. The 35 Autodesk reference views and two additional BAPL views were captured at their reference cameras. Six independently projected STEP landmarks agreed with the two BAPL cameras within 0.000565 pixels. The browser recorded no errors.

## Circular seams in the AP203 gallery, November 20

On `unterlaf.stp`, repeated projections of the same wire dominated the SRC import. Circular edges now share their owner's repaired wires within a read-only traversal. An edge that needs a larger deflection budget receives its own preparation. On ordinary conical arcs, the wire sampler can resolve the seam during tessellation. Retained trims, shared polygon overrides and differing budgets keep their explicit preparation.

Firefox 160 on macOS loaded the same 732,327-byte STEP file with the original bundle from `25a79518` and the rebuilt bundle. The paired benchmark initialized one worker per build, held the input bytes in each worker, discarded two warm-ups and timed ten imports per build. The workers took turns and the order reversed on each pair. A separate run opened the complete comparison gallery six times per build in fresh documents, alternated the order and bypassed saved models. Both cards loaded and all 392 faces matched on each visit.

| Measurement | Original SRC | Updated SRC | Time saved |
| --- | ---: | ---: | ---: |
| Paired worker import, median of ten | 1,818 ms | 1,509 ms | 17.0% |
| Compare gallery import, median of seven | 1,835 ms | 1,532 ms | 16.5% |
| Fresh gallery load, median of six | 2,099 ms | 1,794.5 ms | 14.5% |

The gallery reported exact agreement with shipping WASM across all 392 faces, 8,318 vertices and 7,870 triangles. WASM's final seven-run median was 425 ms. The first-load total includes queueing, fetching, worker startup and viewer setup. GPU draw time is outside that measurement. Archived input `unterlaf.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/unterlaf.stp`).

In Node, strict comparisons of complete importer results matched the original JS build on all 55 STEP files in the AP203 folder, including the existing failed-import result for `snet.stp`. For `unterlaf.stp`, the original JS build, the updated build and shipping WASM also agreed with angular deflection 0.1, inch output, and an absolute linear deflection of 0.03 with angular deflection 0.34.

## Conical wire projection in the AP203 gallery, November 20

Six CPU-profiled imports of `unterlaf.stp` on Node 22.23.4 showed repeated work in the conical face projector. Before the change, one face rebuilt its 121-edge wire 33 times to supply pcurves for different edges. The updated reader builds that wire once. It reuses the repaired pcurves while the ordered occurrences, endpoint coordinates, parameter ranges, transfer precision and working units agree. Changing an untrimmed spline's entry in the STEP vertex parameter cache invalidates the result. Cone interpolation also keys on the two endpoint hints actually passed to pcurve construction.

Across all faces, the number of conical wire builds for edge splitting fell from 382 to 114 per import. Conical projection cache misses fell from 2,723 to 1,275. Sampled time inside conical interpolation fell from 401 to 198 ms per import. Periodic missing-seam selection still accounted for 458 ms, or 29% of time sampled on importer stacks in the updated Node build. These CPU samples include nested calls.

Firefox 160 on macOS compared the previous SRC bundle at `66cc9884`, the updated bundle and shipping WASM on the same file bytes. Each reader had a dedicated worker and ran two warm-ups. The twelve measured rounds used each of the six reader orders twice. A separate test alternated six fresh gallery loads per SRC build with the saved model cache bypassed.

| Median elapsed time | Previous SRC | Updated SRC | Shipping WASM |
| --- | ---: | ---: | ---: |
| Warm worker import | 1,507 ms | 1,116 ms | 406 ms |
| Fresh SRC gallery load, including queue and viewer setup | 1,810.5 ms | 1,512.5 ms | — |

SRC finished sooner in all twelve warm rounds and all six fresh-load pairs. The warm import saved 391 ms and closed 35.5% of the previous time gap to WASM. The fresh-load figure excludes GPU draw time. Archived input `unterlaf.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/unterlaf.stp`).

The live gallery's separate seven-run benchmark measured 1,264 ms for SRC and 415 ms for WASM and reported an exact match on all 392 faces. Strict comparisons of the complete Node importer result also matched WASM and the previous SRC build with defaults, angular deflection 0.1, inch output, and absolute linear deflection 0.03 with angular deflection 0.34. All 55 AP203 files returned the same result as the previous SRC build at default settings, including the existing unsuccessful import of `snet.stp`.

## Periodic seam selection in the AP203 gallery, November 20

For `unterlaf.stp`, six Node 22.23.4 imports per build sampled at 100 µs put `resolvePeriodicMissingSeamAnchor` at 458.2 ms per import (29.6% of samples on importer stacks) in the frozen 0.0.64 working build. Most samples landed in wire preparation and edge projection beneath that function. In 0.0.65 the same measurement took 352.2 ms (24.3%), a 23.1% reduction in time spent selecting seams. B-spline chain projection during wire preparation still accounted for about 165 ms per import.

Topology repair can visit the same earlier owner through several shared circular edges. The importer now prepares that owner's repaired wires once during a fixed face traversal. A separate instrumented import counted 220 preparations of multiwire cylindrical faces, down from 308. Conical faces required 97 preparations in both builds. A recursive visit gets its own table because its eligible predecessors differ. The checker discards its table before publishing new fragments. Live projector histories retain their own reads and writes. On private cylindrical wires, wire validation also reuses the existing line fitting coefficient cache. The cache distinguishes document-space from transferred geometry, the working interval, and the order and values of prior endpoint hints. Periodic wire repair still copies the coefficients before translating a pcurve.

Firefox 160 on macOS ran the frozen and updated bundles against shipping WASM on identical STEP bytes. Each reader ran in its own worker with two warm-ups and twelve measured imports. Each of the six reader orders ran twice. Fresh loads alternated the two SRC builds in six pairs through the comparison gallery with its persisted model cache bypassed. Gallery load ends at viewer setup and excludes GPU draw time.

| Median elapsed time | SRC 0.0.64 | SRC 0.0.65 | Shipping WASM |
| --- | ---: | ---: | ---: |
| Warm worker import | 1,239.5 ms | 1,072 ms | 407 ms |
| Fresh gallery import | 1,414.5 ms | 1,337 ms | — |
| Fresh gallery load including queue and viewer setup | 1,539 ms | 1,453.5 ms | — |

The warm median fell by 167.5 ms (13.5%), closing 20.1% of the measured gap to WASM. The updated build finished sooner in nine of the twelve warm rounds and all six fresh loads. Each fresh load displayed an exact comparison across all 392 faces.

The complete import results for `unterlaf.stp` were strictly equal across both SRC builds and WASM with defaults, angular deflection 0.1, inch output, and absolute deflection 0.03 with angular deflection 0.34. The default mesh contained 8,318 vertices with normals and 7,870 triangles. The two SRC bundles also returned strictly equal results for all 55 AP203 files under default settings, including the existing unsuccessful import of `snet.stp`.

Both repository suites passed. The SRC suite had 5,369 passing tests. The consolidated suite had 5,397 passing tests, 11 skips and three TODOs.
