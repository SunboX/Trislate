# Reference planar frontier repair and edge amplification

## Segment bounds for wire intersection checks

The geometry kernel builds one 2D bounding box tree per retained wire and enlarges every segment box by linear tolerance. The JavaScript checker groups consecutive segments under enclosing boxes and skips a subtree when its box is disjoint from the query segment. It visits surviving leaves in stored pcurve order. At each leaf it tests a proper interior crossing, then the five-degree tangent-angle cutoff, then the enclosed area for a same-wire pair. Accepted pairs insert the querying edge and the intersected edge in that order. Each checker invocation builds its tree from the current pcurve samples, including after mesh repair refines an edge.

Across the eight largest turbine checker calls, 33,711,701 individual box comparisons became 427,016 tree visits. All 45,718 surviving segment pairs reached the intersection test in their original order. A dedicated-worker Chrome crossover used two fresh worker cohorts and 12 warm pairs per model. The median paired import time fell by 65.25 ms on turbine and 6.95 ms on calosoe. The intervals included zero for both NIST controls and the small control from the retired gallery. All 270 complete results matched shipping WASM, including property order, signed zero and every numeric buffer entry.

## Acceptance

Planar B-spline wires must derive their retained nodes, active triangles, and shared edge sampling from reference algorithms. Production must not use captured node cardinalities, active-node slices, triangle templates, or surface-normal fingerprints. Compare full exported oriented triangle-coordinate graphs with the unchanged `dist` importer at default and finer deflection.

## Reference evidence

The mesh repair pass marks a face as failed if the checker still finds
intersecting edges after five amplification attempts. Face meshing
reads this status before choosing a surface algorithm. The JavaScript mesher checks the
recorded failure for linear extrusions as well as planar and B-spline supports. It retains
the empty public face range and the amplified shared edges used by neighboring faces.

On a B-spline extrusion, the checker reads both coordinates from the stored pcurve.
Pcurve approximation projects the interior points
with seeded surface projection. The starting UV comes from the previous
samples. Newton surface projection solves for U and V together, using the extrusion adaptor
for its values and derivatives. A nearly parallel tangent or a large step can trigger
isocurve projection, which projects onto the U lines and the translated B-spline at constant V.
The interpolation walk also retains projected natural-boundary endpoints and unwraps
closed U coordinates after projection. An one-dimensional nearest-basis solve changed
interior U coordinates even when the 3D polygon and final intersection count agreed.

The two checked rails produced the working coefficients for all 50 poles. All six
wire-checker rounds matched every UV component. Five additional generated trims compare
complete pcurve degree, knots, poles and adaptor evaluations with the compiled reference
on polynomial, rational, oblique and periodic extrusions.

- Polygon cleanup (2648–2760) removes left-side triangles and recursively visits interior vertices and intersecting links. Removing only triangles immediately adjacent to polygon edges leaves overlapping triangulations.
- Polygon triangulation (3030–3290) corrects intersecting frontier links before decomposing the simple polygon. It meshes significant loops, removes small loops, splits point-on-segment contacts, allocates replacement links immediately, and records frontiers excluded from subsequent walks. Loop processing passes a slice of the edge sequence without adding a closing fan.
- Segment intersection uses the parametric coincidence tolerance for segment classification and the smallest positive normal double for the line determinant. Shared endpoint, glued, proper crossing, and point-on-segment cases have different consequences.
- Face boundary validation (25–191, 246–282) selects proper pcurve segment crossings. It excludes crossings below five degrees and same-wire loops smaller than `pi * (2 * faceDeflection)^2`. It examines retained curve-parameter order, independently of classifier orientation.
- Edge refinement (40–81) divides an affected edge's deflection by three, bounded by linear tolerance. Mesh repair sets the minimum mesh size to that coincidence tolerance. The minimum point count starts at the previous count and increases by one when an owning outer wire has at most two edges. There are at most five amplification rounds.
- Mesh repair clears and retessellates the shared topological edge. All owners therefore consume the new retained parameters; an earlier edge polygon must not override them.

## Implementation

`replay-polygon-interior-cleanup.mjs` ports recursive reference cleanup. `replay-polygon-frontier-cuts.mjs` ports boundary correction and subsequent edge-based decomposition against the live replay state. Replacement links and triangle insertion retain shared allocation order, frontier orientation, and the skipped-frontier set across reference repair passes.

`reference-planar-wire-replay.mjs` consumes full per-edge sample-chain metadata, computes the reference classifier range, allocates nodes in stored curve order using reference UV coincidence, and performs Watson insertion plus frontier repair. The flat classifier remains a separate traversal. A valid triangulation may leave allocated nodes unused.

`reference-mesh-face-checker.mjs` and `reference-planar-edge-amplification.mjs` replace relative-normal selection with actual pcurve intersection checks and reference retessellation. The current planar adaptor covers line and B-spline pcurves; unsupported adaptors leave this replay unavailable. Transferred parameter ranges remain authoritative even when topological vertices move. Sampling results are cached by shared owner context, meshing budget, units, and face-tolerance context.

The former single-loop endpoint-cardinality, four-edge fixed-count, and two-edge fixed active-subset paths were removed. Earlier shared polygons now yield to reference-amplified B-spline parameters.

## Verification

- New reference stage regression: two retained 14-node planar boundaries enter frontier adjustment with the exact reference 29-triangle initial graph and finish with the exact reference six-triangle graph. No node-subset table is supplied.
- New reference amplification regression: selected upper boundary parameter arrays and final deflection match diagnostic WASM exactly, including the reference nine- and ten-point retained arrays. The arrays are obtained from the live oracle in the test.
- Full public exporter regression: twelve planar faces across two bundled assemblies match unchanged `dist` oriented triangle-coordinate graphs at default and explicit 0.002 linear / 0.5 angular deflection (24 comparisons). Coordinate keys use the existing 1e-8 export comparison precision.
- Wire intersection regressions cover substantial and sub-deflection loops, shallow crossings, shared endpoints, different-wire crossings, and translated/rotated/scaled inputs.
- Focused final command covered reference stage comparisons, wire intersection checks, structural guards, exported graphs, previous concave planar fixes, retained shared B-spline samples, and shared polygon behavior: 27 tests passed, zero failed. Evidence: `/tmp/reference-planar-complete-focused.log`.
- Broader shared replay suite before final edge-amplification integration: 35 tests passed, zero failed, including reference seam connectivity. Evidence: `/tmp/reference-planar-frontier-integration.log`.

The root task owns consolidated source/baseline suites and both live gallery checks. These focused results establish the repaired planar behavior, not complete gallery parity.

## Faceted line-only planar wires

The same reference Watson path now also handles single planar wires composed of lines. The previous ear-clipped path selected different triangles even when the boundary and triangle counts matched. A faceted solid comparison initially found 426 differing complete face graphs; reference boundary allocation resolved all but seven near-cocircular ties.

Polygon loop transfer (65–187) defines the remaining arithmetic and ownership. The point-pair binder retains the first generated 3D line and its length. Reused edges compose the stored orientation with the new owner face. Pcurve endpoints come from point-to-surface projection, which evaluates plane coordinate recovery by transforming the scaled point and then adding the transformed plane-origin translation. The linear pcurve is sampled at the retained first-owner 3D length. Mesh boundary repair then copies neighboring endpoint UVs in wire order. Subtracting source-unit vertices before projecting, or projecting topological endpoints independently, changes these UVs by a few ULP and can change Watson's near-cocircular diagonal.

`polyloop-curve-bindings.mjs` records that ownership before shell grouping. `reference-polyloop-pcurves.mjs` computes stored line pcurves and endpoint healing in working units; `reference-planar-wire-replay.mjs` uses their curve order and reference metric. The implementation uses only point identity, source face orientation, analytic plane geometry, retained line length, and unit context.

Verification after this integration:

- All 768 faceted solid faces in the bundled faceted exchange example match unchanged `dist` complete oriented triangle-coordinate graphs at the existing 1e-8 comparison precision. The regression checks every solid face, including the seven near-cocircular cases.
- The planar line projection gap and public whole-shape deflection remain exact against the reference budget.
- The combined planar, bounds, shell-order, reference frontier, B-spline graph, and shared replay run passed 35 tests with zero failures (`/tmp/reference-planar-polyloop-integration.log`).
- Fresh public compare audits reported zero mismatches over all 777 faces of the faceted solid and standalone surfaces, plus 155 and 24 faces in the separate clip and cylinder/cube faceted examples respectively (`/tmp/socks-planar-watson-fresh.json`, `/tmp/clip-planar-watson-fresh.json`, `/tmp/cylcub-planar-watson-fresh.json`).

The incremental replay graph now preserves each newly synchronized link ID, matching a full rebuild and allowing reference skipped-frontier identity checks after deferred triangulation. The existing incremental/full-rebuild regression and the shared replay/reference frontier group pass (31 tests, `/tmp/reference-replay-link-identity-fix.log`).

## Analytic pcurves and multiple wires

Plane projection preserves the parameterization of the analytic 3D curve when constructing its planar pcurve. Curve projection onto a plane reconstructs a circle's radius from projected axis points; copying the source radius can differ by several ULP. The new `reference-planar-analytic-pcurve.mjs` follows these projection and frame-normalization operations, and uses the existing reference sine/cosine evaluator for circle point evaluation. Retained 3D parameters are evaluated on the pcurve independently of topological endpoint XYZ. Polygons with missing parameters or parameters outside the transferred interval are resampled from the reference curve range rather than inverse-projected or accepted from an opposite circular half.

Shape traversal (59–89) places the outer wire first, then retains other wires in source order. The outer wire search (226–251) chooses the first nonnegative signed wire area result, defaulting to the last wire. Signed wire area (104–146) uses curve sampling (1228–1250), including its per-curve sample distribution and orientation. `reference-planar-multiwire-replay.mjs` ports this order, shares endpoint allocation across wires, and sends their directed frontiers to the same reference Watson and frontier-repair kernel as single loops. The specialized annulus implementation with prescribed starts, owner combinations, ring alignment, and count matching was removed; annuli use this general holed-face path.

Missing seam repair (1950–2045) prefers a common wire endpoint, or the nearest endpoint when none is shared. Shell assembly creates replacement edge intervals and their surface-evaluated seam vertex. The circular interval sampler now applies this shared algorithm to cylindrical as well as conical owners and preserves a full-circle pcurve turn while unwrapping. Each replacement interval runs reference circular arc sampling independently. This fixes annular Watson ties caused by using one whole-circle angular walk for a split edge.

Reference diagnostic regressions compare every captured planar pcurve sample, retained split parameters, and full face graphs. A fresh default-budget public audit resolved all 49 previously differing planar graphs in the bundled holed mechanical assembly. The broader eight-test planar group passed before the explicit duplicate-removal work (`/tmp/reference-planar-multiwire-integration.log`). The new stricter fine-budget regression exposed eight cone-shared circles whose retained split differs from reference; that remains an active seam-selection investigation, not a waived expectation.

## Reference allocation replaces duplicate padding

Mesh initialization (98–126) registers each retained pcurve point, allowing reuse of an existing node, and records the frontier node in the used-node map. Triangle collection (240–260) adds only interior nodes absent from that map. Node export (267–278) emits exactly the mapped nodes. Edge counts and curve types do not determine the size of the exported vertex array.

The two predicates selecting ten edges with six lines/four circles and fourteen edges with eight lines/six B-splines were deleted, together with their single-loop padding and exports. The nearby curve-count predicate for retaining artificial hole-bridge duplicates and the unused duplicate-preservation option were also removed. The shared arbitrary duplicate helper was deleted after its open-band callers were replaced. Reference boundary allocation now determines retained unused nodes; there is no arbitrary first/middle-vertex append operation.

`planar-reference-frontier-allocation.test.mjs` exercises 9/10/11-edge line/circle wires and 13/14/15-edge line/quadratic-B-spline wires, with three translations/scales and cyclic edge reorderings for 18 cases. It compares direct sampler node counts, exported vertex multisets, complete oriented triangle graphs, and reference normal arrays. Restoring the previous source through a read-only loader reproduces the two-extra-vertex failures at both removed gates; current source passes the varied full-output checks. The test fixtures are generated from analytic geometry in code, with no captured reference vertices or triangles.

Node insertion setup (62–120) computes the complete classifier range before registration and configures the mesh vertex index with UV tolerance divided by the range delta. Its cell sizes are fourteen times those scaled tolerances. Parameter tolerance calculation (122–137) derives plane resolutions from the stored face tolerance, enlarged by 1.1, and the U/V spans. The face tolerance initially comes from linear tolerance; a maximum over edge or vertex tolerances is a different quantity.

`reference-uv-node-registry.mjs` ports vertex proximity test (22–49), vertex registration (71–85), and spatial grid's truncating cell indices and prepended target order. UV coincidence uses strict comparisons and selects the nearest matching node; an equal-distance tie retains the most recently inserted candidate. The inspector selects its circular or rectangular test from the squared V tolerance. Topological endpoint IDs never determine reference node identity. Both planar wires and the cylinder allocator share this registry; repeated adjacent node IDs do not create links.

The new endpoint-identity regression reuses reference-tested pcurve samples with unchanged, missing, distinct, and repeated external endpoint labels. Before the registry port, missing labels doubled the five-node wire; afterward all four cases preserve the reference vertex multiset and complete triangle graph. The three registry semantics tests and eighteen varied full-output cases also pass (`/tmp/planar-reference-uv-allocation-green.log`).

Planar B-spline pcurves now use their retained curve parameter and projected control net, following the same reference separation of UV and 3D edge points as analytic curves. This resolved the remaining 43-vertex/41-triangle mixed planar face's eighteen differing oriented triangle keys. The expanded spline export regression passes all 26 face/budget comparisons, including its finer budget (`/tmp/planar-ph4-complete-graphs.log`).
