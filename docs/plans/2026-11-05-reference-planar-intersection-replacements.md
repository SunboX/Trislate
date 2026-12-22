# Reference planar intersection replacements

The planar repair stages follow intersecting wire repair, edge splitting, vertex merging and face repair in the checked-in geometry algorithm.

Intersections retain both point and overlap results. Endpoint cuts, short overlaps and large shared segments use reference parameter-span and vertex-tolerance tests. Replacements propagate through the shared shape context with their stored child order and occurrence orientation. Vertex unions preserve the first reference vertex's coordinates and copy the second edge and its neighbors. These rules select behavior from geometry, topology and tolerance, without model identities or prescribed mesh counts.

The evaluator uses two rules for split points. An edge whose 2D and 3D parameters agree uses direct curve evaluation. A split edge with that flag cleared uses the full 2D curve evaluator and surface value. The intersector's domain does not trim that adaptor. Edge splitting independently evaluates the 2D curve when checking its vertex tolerance. Cached adaptor point evaluation and direct curve point evaluation can differ by a raw binary64 value, so they are not interchangeable.

The fast edge parameter transfer branch also reconstructs the copied interval through alpha/beta; returning the proposed split parameter directly changes raw results on shifted knot domains.

Both self-wire and inter-wire splits replay projected edge range transfer. The reference linear candidate is reconstructed using the old range's alpha/beta fractions. The solver first tries a seeded projection and then a bounded projection. Distance comparisons determine whether to keep the linear estimate or the projected parameter. The 2D curve point used during this transfer comes from a fresh adaptor over the current edge range.

Generated vertices retain their working-coordinate snapshots across source-coordinate serialization, shape-context replacements and worker transfers. Rehydration checks the existing unit and coordinate snapshots. It does not recompute a physical replacement vertex through another unit conversion or replace it with an interior curve sample.

Self-wire repair defers multiwire orientation until inter-wire replacements finish. Face partitioning also retains the wire-count test for assigning holes. Before mesh checking, the importer chooses the first wire with nonnegative sampled area as the outer wire. If every area is negative, it chooses the last wire. Mesh repair must use that same wire order because reference segment intersection is directional. Failed faces remain empty after the reference five refinement rounds.

The root solver evaluates the implicit curve residual from positions alone when the sample needs no derivative. Compact knot multiplicities are counted once for the unchanged reference sampling budget.

Orientation probes evaluate the 2D curve directly. Polygon sampling and projection retain their separate adaptor evaluation histories. Degree-one closing pcurves use a global closest-point search over knot intervals, including the ordered endpoint checks, interior-knot minimum, parameter resolution and endpoint postprocessing.

The single-curve intersection overload uses a doubled whole-curve polygon lattice. It does not apply the two-curve minimum of twenty samples or intersect independent knot spans. Its ordinary section-point branch shares one fresh full pcurve adaptor between point evaluation and Newton's first derivative evaluations. The separate reference tangency-zone branch remains outside this replay and retains the existing fallback.

A forward working wire is a private view until topology repair actually repairs or reverses the wire. An unchanged reference wire retains its original occurrence storage. Rebuilt local orientation is carried through owner records, snapshots and workers so mesh repair does not compose the original STEP face/bound senses again. Reversing an occurrence also reverses both endpoint-tolerance snapshots; those tolerances remain attached to the same physical vertex identities.

The exporter emits the surviving Watson connectivity directly. The planar multiwire sampler preserves that direction, with only the face reversal applied. Node collection retains registered UV-node identity even when two used nodes have identical physical XYZ. Neither case justifies a normal-based winding correction or XYZ welding.

Validation of the equivalent candidate before integration:

- 233/233 gallery models have identical complete public reference results.
- 720/720 generated mixed-wire imports match exactly, versus 606 before the intersection replacement work.
- 288/288 generated all-polynomial imports match exactly, versus 23 before that work.
- 288/288 face/bound-orientation variants match exactly, versus 174 before the orientation corrections.
- 1,068 supported ordinary self-intersection queries match reference exactly across degrees, rotations, scales and trimmed ranges. The 228 generated tangency-zone queries are explicitly unsupported by this new branch.
- The 88 focused repository tests and 104 topology/recovery/shared-edge checks pass. Eight focused tests compare 90 complete public reference imports. Three retained reference self-intersection oracles cover position and tangent adaptor history. Two vertex-ownership invariants and a complete shared-shape import cover tolerance reversal.
- The shifted-knot fast-copy test verifies both reference child intervals. Earlier scalar-root checks covered 6,000 varied and 2,400 short-domain intersections, plus 134,595 classification queries.

The integrated planar implementation subsequently passed `npm run test:src` (4,799 tests, zero failures) and `npm test` (4,827 tests, zero failures), all 2,097 raw browser comparisons, 121 real-worker cases and all eight comparison pages. The pages reported 466 timing cards and 233 matching model summaries. Frozen source, bundle, test and reference-reference inputs were unchanged throughout those checks. These results establish the stated coverage, rather than complete geometry kernel parity; later library changes repeat the same acceptance gates.

The WASM speed target remains open. Neither the owned line-direction cache nor the exponent-spacing lookup prototype established a reliable paired gain, so both were excluded. Subsequent reference-derived projection reuse is described in [the cylinder tolerance notes](2026-11-05-reference-cylinder-pcurve-tolerance-reuse.md). Warm import measurements exclude engine initialization and rendering.
