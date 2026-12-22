# Bounded overlaps between adjacent wire edges

[Adjacent wire repair](../../src/brep/planar/healing/adjacent-wire-healing.mjs) processes isolated 2D intersection points in order, then considers one endpoint of each bounded overlap.

1. Start with the first endpoint of the overlap. If it lies in the interior of either trimmed curve, select the last endpoint instead.
2. Keep the selected endpoint only if it lies in the interior of at least one of the two curves.
3. Apply the usual parameter-range and physical-edge checks before updating shared topology.

The intersector preserves the position of each endpoint relative to both curves when it merges results across C1 intervals. Losing those classifications can change which endpoint determines the shared vertex tolerance.

[Quadratic trim tests](../../test/src/mesh/reference-adjacent-bounded-intersections.test.mjs) compare the intersections and final shared tolerances for partial, reversed, nested and coextensive overlaps, endpoint-only contacts and separated curves.
