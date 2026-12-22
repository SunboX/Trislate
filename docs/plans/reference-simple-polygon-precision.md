# Precision and edge orientation in simple polygon decomposition

[Polygon decomposition](../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs) rejects a base edge shorter than `1e-9` in parameter space. It uses the same strict comparison for the perpendicular distance from a candidate pivot to that edge. A pivot exactly at the threshold remains eligible. Both tests previously used `<= 1e-12`.

## Locating the first difference

The investigation supplied the normalized boundary UVs and constraints from the first meshing pass directly to the triangulator. All 54 initial Watson insertion graphs, element ID sequences and super-triangle coordinates agreed with the diagnostic trace. The first 26 triangles emitted during polygon decomposition also agreed.

The next difference occurred on an identical polygon. The old test admitted a pivot at perpendicular distance `3.565542816522722e-10`. Applying the parameter tolerance rejected it and restored agreement through the first 63 triangles. Reproducing the entire boundary graph also required retaining deleted link slots and preserving stored edge directions. Whole-model comparisons additionally depend on the input pcurves and node registration.

[Precision tests](../../test/src/mesh/reference-simple-polygon-precision.test.mjs) cover generated polygons at two extents, a short base edge and a pivot exactly at the threshold. Three of the four cases failed before the change. All four passed afterward, along with the inner-wire and two-latitude torus controls.

For diagnostics, pass `recordFrontierCleanup: true` to the reference reader's `ReadStepFileWithTrace`. The option defaults to false. While the selected face's boundary collector is active, it writes `FRONTIER_CLEANUP_STATE` and `FRONTIER_CLEANUP_KILL` to standard error. These records include the live indexed links immediately before constraint processing. Use `recordOriginalMeshingPass: true` and compare the serialized output against the shipping build before relying on the trace.

## Reading deleted links during polygon cleanup

A polygon captures its signed link IDs before cleanup. Removing a link clears its active membership and node adjacency and queues its ID for reuse. A surviving triangle may still need that slot. In [the indexed link map](../../src/mesh/sampler/bspline/polygons/indexed-link-map.mjs), iteration and `has` report live links, while `get` can read a deleted slot until its ID is reused.

Triangle insertion receives the polygon's original first edge and the two replacement edges allocated during decomposition. Recreating all three from vertex pairs could allocate a deleted boundary link again and change the next polygon traversal.

Even when both graphs had identical live IDs, endpoints, adjacency and triangles, one traversal still diverged. Near-collinear intersection tests can classify a point differently when a segment is reversed. The intersection check and polygon decomposition now pass the stored edge directions to the segment test independently of the signed traversal order.

The link lifecycle regression (`79b3499ecd01:test/src/mesh/reference-bspline-frontier-link-lifecycle.test.mjs`) feeds the first pass's normalized UVs and curve-ordered constraints into the triangulator. The diagnostic face retained 54 boundary nodes and eight oriented triangles. The earlier implementation produced 13 triangles. After both corrections the full oriented triangle multiset agreed. [Link storage tests](../../test/src/mesh/reference-polygon-link-storage.test.mjs) also remove each edge of a generated polygon in turn and check translated, nearly collinear intersections.

## Preserving pcurve orientation

The stored direction of each boundary link comes from its healed pcurve occurrence. A clockwise outer wire can therefore yield an empty triangulation. On a second diagnostic face, all 47 initial Watson insertion graphs agreed, yet forcing counterclockwise orientation reversed all 47 boundary links. Preserving the original directions reproduced the empty boundary result while keeping the same triangulator.

B-spline allocation now keeps physical-edge order, shared node identity and the healed occurrence directions. [Orientation tests](../../test/src/mesh/reference-bspline-frontier-orientation.test.mjs) vary winding, outer and hole labels, and the underlying curve direction. Four of eight cases previously failed. All eight passed after removing the area-based reversal. The import regression also checks the empty mesh result against the shipping build.

[A completed triangulation](../../src/mesh/sampler/bspline/trim-control-replay.mjs) sets `replayComplete` even when it produces no triangles. Dispatch then commits no nodes. Unsupported wires and null results leave the marker unset so the general triangulator can still run. Previously it also ran after successful empty results and filled the face again.

## Orienting multiple wires during transfer

[Face orientation](../../src/mesh/sampler/bspline/face-orientation.mjs) classifies each wire against the other wires and a point at infinity. It records any necessary reversal while processing the face, before later faces modify shared edge ranges. Traversal applies that decision before copying endpoints and registering nodes.

The diagnostic trace showed why timing matters. A valid reversed test face required all three wires to change direction. The face with the empty result already classified as an outer bound during transfer, although its later sampled boundary ran clockwise. A final signed-area check cannot distinguish these histories. [Multiple-wire tests](../../test/src/mesh/reference-bspline-face-orientation.test.mjs) cover curved and flat supports, rigid rotation, reversed orientation and several meshing settings.
