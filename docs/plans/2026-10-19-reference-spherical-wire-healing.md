# Reference spherical physical-wire and natural-bound lifecycle

Circular spherical trims must pass through the same physical-edge lifecycle as the comparison build before the mesh classifier and range splitter consume their UVs.

The first observed divergence on the two circular spherical faces in `iso14649-demo.stp` was after projected pcurve sampling: the source retained the correctly different raw endpoints, but skipped nearest endpoint connection. The reference healer sequentially copied neighboring pcurve endpoint UVs before collecting classifier ranges. Applying that stage to the original three-circle wire makes both complete reference face graphs agree at default settings, varied absolute/angular deflection, and inch output. The original reference meshing trace was used; isolated face remeshing is a separate operation and is not this reference.

## Physical pole edges

Wire degeneracy check and degenerate edge repair insert a physical two-point degenerate edge between distinct spherical pole branches before mesh-wire ordering and endpoint healing. Merely passing every circular chain to the model healer joins distinct pole branches and changes the constrained frontier.

`reference-spherical-wire-healing.mjs` follows the spherical missing-edge branch:

- Compare adjacent 3D endpoints with the working topology repair and vertex precision;
- require proximity to a spherical singularity;
- evaluate both UV endpoints and their midpoint through degeneracy test;
- use the reference surface evaluator resolution conversion, the reference ratio `10`, and the final precision-resolution guard;
- add the physical pole pcurve, then replay reference wire ordering and sequential model healing.

The source references are wire degeneracy check, degeneracy test, surface parameter resolution along U and V, wire registration, and nearest endpoint connection.

### Repeated queries during STEP transfer

Edge repair attaches each generated pcurve to its physical edge. A private JavaScript STEP transfer retains the circle-on-sphere projection for its exact interval, working units, precision and two ordered endpoint hints. Each wire receives independent coefficients and endpoint arrays.

After earlier topology replacement map replacements have been applied, repeated queries for an unchanged circular wire can reuse the pole edge already observed by degenerate edge repair. The lookup checks the ordered circle occurrences, endpoint coordinates, ranges, vertex tolerances and senses. It repeats the original working-vertex registrations. Changed wires, custom mesh runners and active diagnostics execute the full check.

In a 24-pair warmed Chromium comparison, these changes reduced B34's median paired import time by 9.80 ms from the preceding implementation. Its importer median was 57.20 ms, compared with 56.45 ms for the pre-task JavaScript and 23.10 ms for shipping WASM. An independent 48-pair run isolated the pole-edge observation from pcurve reuse. It saved 4.85 ms on B34, winning 45 pairs. The paired B27 median changed by +0.05 ms, with a median interval of −0.10 to +0.20 ms. Both optimized implementations produced the exact shipping public results.

Topology repair reads each physical vertex tolerance even when the wire was previously found to contain a pole edge. Mesh repair's private source Map can use the same observation when it belongs to that exact incidence table and still has the intrinsic numeric lookup. Each reuse compares the current vertex values, interval and ordered geometry. An independently mutable checker or foreign reader takes the full projection path.

## Natural spherical outer bounds

A negative isolated wire on a closed spherical support removes a hole when it contains neither a physical degenerate edge nor a seam. Natural boundary requirement test and natural boundary insertion add the full natural sphere boundary; reversing a small patch cannot reproduce this topology.

`reference-spherical-natural-boundary.mjs` computes signed wire area from the stored pcurve coefficients, selects the periodic seam through the shared reference free interval subdivision/widest free interval selection replay, and shifts the original trim into that rectangle. The natural outer wire has two occurrences of the full-latitude approximated meridian and two pole edges. Their node allocations remain distinct at coincident 3D poles. The original reversed trim remains an inner constraint, and the ordinary sphere range-splitter lattice is filtered against both wires.

The approximation, curve walker, range splitter, Delaunay insertion, and final node collection derive every sample and retained slot. No counts, coordinate tables, fixture recognition, or refinement quotas control the result.

## Reference traversal order and verification

Delaunay mesh initialization heap-sorts frontier nodes in metric `U + V` order before inserting them. The circular spherical path previously used the source-order default, which produced the same triangle set but a different element lineage and float normal accumulation. The source now requests the reference heap ordering explicitly.

Mesh initialization visits every pcurve occurrence of one physical edge before visiting the next edge. For a sphere's natural boundary this means both full-latitude meridian occurrences precede the two degenerate pole edges. Each pcurve's points are registered in increasing 3D curve parameter order; its orientation reverses each directed link without reversing link allocation order. Visiting edges in classifier-loop order changed the recycled-link FIFO, final triangle traversal, and float normals even when every position and oriented triangle already matched. The natural-bound producer now retains these physical node/link allocation stages separately from classifier traversal.

The new selected-face `triangleElementIds` diagnostic records active triangle set keys in the original triangle collection output order. Its regression test checks positive unique IDs aligned with the output triangles and requires the original unrounded trace points and triangle buffer to equal checked-in dist before using those IDs as an oracle. The diagnostic public writer's Float32 packing remains separate from raw trace evidence.

Fresh checked-in-dist comparisons of three code-owned spherical trims exercise radius changes, split arcs, oblique support axes, coordinate permutations, translations, reversed face sense, and absolute/angular/inch settings. All six comparisons retain matching metadata, complete oriented graphs, and unused slots. The maximum position difference is `2.463e-14`; the maximum normal difference is `3.683e-16`. Existing `1e-9` position and `1e-7` normal guards remain unchanged. Separate spherical pole, periodic seam, curved-frontier, and range-splitter controls verify the neighboring paths.

## Shared physical circle on a spherical wire

The curve projection onto a surface carries the preceding edge’s projected endpoints through the forward spherical wire. The accepted circle can be a two-pole B-spline or a cubic. Periodic wire shift correction then places the resulting coefficients. The JavaScript transfer retains that curve on each shared circular occurrence, including its working unit and support. Subsequent owners and mesh repair copies read the stored coefficients.

Segment subdivision evaluates the raw 2D curve point evaluation and the transferred surface point evaluation. Its midpoint test compares the squared distance to the chord with the squared working-unit edge budget. The original-pass regressions check the resulting shared polygon, including subdivision decisions, ordered positions, normals and connectivity. On a STEP Tools rear assembly import in feet, 742 requests for incident spherical circles read the curves retained when 72 original spherical wires were projected.
