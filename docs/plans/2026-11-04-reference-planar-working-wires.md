# Reference planar working wires and Watson tolerance

Face repair resolves loops within a wire before intersections between wires
and corrects orientation last. A shared-vertex branch must therefore be split before
intersections against another wire are inserted. Splitting after intersection
repair changes edge occurrence order, the retained pcurve history, and node IDs.

The working wire also has a separate orientation from its original STEP
bound. STEP face transfer composes EDGE_LOOP bound orientation with
the FACE_SURFACE sense, while POLY_LOOP uses the bound sense
directly. The importer visits the oriented edge occurrences in order,
then builds a forward wire from them.
Subsequent traversal visits the face in forward orientation. Reapplying
the original face sense to this rebuilt wire reverses it a second time.

The correction records local orientation only when loop repair commits a rebuilt
face. Every bound rebuilt in that operation retains its working order,
including unsplit companion wires. Later orientation repair reverses this local
state along with the original bound sense. Untouched faces keep the existing
representation. Original transfer bounds remain available for pcurves that were
created before repair. No model name, edge count, target mesh size, UV template,
or prescribed connectivity selects this behavior.

During node insertion, the mesher divides each axis tolerance by its
parameter range. When retriangulating around a new vertex,
the containment test uses the sum of the squared axis tolerances. The JS planar node registry
already calculated these axis tolerances but discarded their squared sum before
Watson replay, which then used its default. The correction carries the same
squared tolerance through single-wire and multiwire allocation and scaled
triangulation. Coincidence tolerances and cell sizes keep their separate roles.

Reference diagnostic evidence for the reversed crossing-wire regression matches all
scaled nodes, final UVs, triangle element IDs, frontier connectivity, final winding,
and the squared tolerance. Generated audits cover 108 noncrossing branch cases,
48 combinations of STEP orientation and line direction, 96 crossing cases, and
240 near-overlapping spline cases. The latter improves from 154 to 156 complete
reference matches with no regression; its remaining 84 differences are still open.
The additional 96-case two-, three-, and five-lobe branch audit improves from
24 to 72 complete reference matches with no raw or render regression. Its remaining
24 differences are also open.

The subsequent [reference spline bounds and endpoint correction](2026-11-04-reference-spline-bounds-and-endpoints.md)
brings the overlap audit to 189/240 complete reference matches without regressions.
Its remaining 51 cases are still under investigation.

The reviewed implementation passes 2,097 browser comparisons over all 233 models
in the eight requested folders at nine settings, 24 real-worker comparisons,
and 39 focused geometry, ownership, seam, and topology tests. A public custom
runner observes the same 4,366 curve-type reads over 200 edges and identical
output. Five new reference-backed regressions pass; four fail on the preceding
implementation and one protects previously correct contained-hole behavior.

A quiet balanced 50-round import benchmark (48 measured rounds) retained identical
complete-result digests. The paired median production-minus-candidate import time
was -0.05 ms, with 23 of 48 candidate wins; no speed improvement was established.
The corresponding warm-import medians were 86.55 ms before, 86.15 ms after, and
27.65 ms for WASM. Worker transfer and rendering are separate from these import
numbers. The WASM speed target remains open.

Run `npm run test:src` and `npm test` after integration. Required integrated
suite results are recorded only when those commands and frozen-input verification
finish; the preceding production tree passed both before this integration.
