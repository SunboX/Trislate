# Reference curved face classification

Planar wire repair now retains the reference distinction between all topological edge occurrences and the edges visited by connected wire traversal. An incomplete walk makes the UV classifier use the analytic face classifier over all occurrences. Its sampled polygon alone cannot determine the material side of a branched wire.

The analytic classifier follows alternate ray selection, boundary membership test, 2D boundary crossing comparison and curve transition. The polygon's reference chord deflection controls when analytic classification is required. The line/line parallel threshold and the parametric curve tangent threshold belong to different reference algorithms and remain separate.

Line/spline intersections require a complete root search, including consecutive near-null samples, both signed boundary solves, isolated roots outside null intervals, and the reference distinction between zero threshold and function tolerance. The intersector clips overlap segments against the line domain, projects clipped parameters with the reference locator, and tracks endpoint flags before checking endpoint pairs. When it collapses a segment to one point, only that first point contributes endpoint flags. The classifier considers the first point of an overlap segment, as reference 2D boundary crossing comparison does.

Split-edge range transfer first uses a seeded closest-point projection, then its bounded-adaptor projection fallback. A bounded adaptor must not receive the separate unbounded 3D curve range extension. Two-dimensional extrema preserve the independent first- and second-derivative evaluations and the eleven-probe derivative tolerance.

Completed reference meshing with no domain elements emits no nodes or triangles. It must not invoke a fallback triangulator merely because the successful reference replay produced an empty result. This follows triangle collection and the importer's null-triangulation handling.

Validation before integration:

- All 233 comparison models have identical complete public import results.
- All 240 generated overlapping-wire imports match the reference, correcting 51 previous mismatches with no regressions in that matrix.
- All 134,595 classification queries match the reference across 240 generated models and 522 wires.
- All 522 reference wire traversal orders match, including incomplete traversals.
- All 6,000 varied bounded line/spline intersections match the reference.
- All 2,400 short-domain tangent cases match reference point parameters, transition types and segment parameters, including 1,031 overlap cases.
- The 88 focused repository tests pass. Six additional repository tests compare 36 complete imports with the reference production WASM across rotations and units.

These checks do not establish complete geometry kernel parity. The later [reference intersection replacement work](2026-11-05-reference-planar-intersection-replacements.md) corrects the observed overlap, transfer and working-coordinate divergences, with broader generated coverage and scoped acceptance checks. No sample identities, prescribed output counts, coordinate templates or model fingerprints select production behavior.

The speed target remains open. A balanced browser timing experiment did not establish a repeatable speed improvement from sharing cylindrical projection records across independent evaluator identities, so that experiment was excluded. The classification correction is retained for reference correctness.
