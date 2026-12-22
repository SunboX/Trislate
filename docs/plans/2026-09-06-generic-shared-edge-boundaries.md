# Generic shared curved boundaries

The direct B-spline and toroidal boundary paths must derive their retained points from the input curves and meshing settings. They must not select coordinate tables, mirrored coordinate variants, or target counts from circle radii and B-spline pole counts.

## Reference evidence

Curve tessellation setup halves the edge deflections and uses a minimum of four retained points for circles. Circular arc sampling computes the segment count from arc angle increment and evaluates a uniform parameter walk over the trimmed interval. Pcurve deflection refinement additionally checks each owning pcurve.

The full-shape diagnostic trace for the existing `0805.step` fixture records the four toroidal output faces 3, 22, 64, and 97, plus direct B-spline output faces 27, 49, 70, 71, 85, 86, 114, and 116. Recording output indices and unresolved edge records preserves the reference edge polygons when healed STEP source identifiers are unavailable. Meshing the whole shape preserves the shared-edge context used by the browser importer.

## Changes

- Removed the direct B-spline coordinate-table fallback, its signature-based 23-point fallback, and the table-presence gate on shared cylinder B-spline donors.
- Replaced toroidal circle coordinate tables with the reference trimmed circle range and curve-level deflection budget.
- Removed the toroidal seven-pole B-spline restriction and its fixed point-budget fallback. B-spline boundaries retain the tangential-deflection and owner-pcurve sampling path.
- Kept face-local pcurve UVs beside the shared 3D edge points.
- Require actual meshing settings for the toroidal boundary helpers. A missing whole-shape budget cannot reproduce reference discretization; existing trace tests now supply the settings they already compute.
- Correct the common circle counter's precise distance and angle floors to reference linear tolerance (`1e-7` in transferred working units) and angular tolerance (`1e-12`). Preserve the reference one-million-segment upper limit.

## Verification

`test/src/mesh/toroidal-edge-discretization.test.mjs` covers arbitrary placement, scale, tighter linear deflection, and the reference circular angular budget. These regressions failed against the old fixed tables and fixed-count bucket.

`test/src/mesh/reference-shared-boundary-output-parity.test.mjs` compares all 48 retained edge chains across the twelve traced faces against a live reference full-shape import. Counts match exactly and every retained position agrees within `1e-11` model units. This regression requires the diagnostic WASM build and skips when it is unavailable.

The existing lower and upper mirrored toroidal boundary-geometry regressions also pass against the checked-in dist/WASM importer. Complete face triangulation and gallery rendering remain part of the broader parity verification; matching shared edge polygons alone does not prove either one.

`test/src/mesh/reference-circular-precision-budget.test.mjs` uses a code-owned circular cap and the checked-in dist/WASM importer. At a `2e-7` linear deflection the old counter retained 91 points instead of reference's 284; at a `2e-7` angular deflection it retained 12 instead of 102. Both budgets now match, including the equivalent centimeter-source case. The reference segment cap also has a direct regression.

## Stored pcurve adaptor evaluation

The AP203 rational B-spline comparison exposed a distinct reference evaluation contract. 2D edge sampling obtains an 2D curve evaluator from the edge parameter provider and calls its point evaluation. Its B-spline span-polynomial cache produces slightly different floating-point values from the underlying 2D curve point evaluation used by pcurve deflection refinement.

The projected-curve evaluation object had routed both operations through direct curve evaluation. Its public meshing `evaluateUv()` now uses the existing adaptor evaluator; `evaluateParameters()` continues to use direct curve evaluation for deflection probes. A code-owned planar cubic regression distinguishes both results without rounding.

Before this correction, the `moon_buggy.stp` comparison had eight mismatched faces. On its first mismatched face, the first four surface-node insertions agreed with reference and the fifth chose a different cocircular diagonal. The generated seed UVs agreed within 1.1e-15; the boundary UV arithmetic changed the U range scale by one ulp. Diagnostic substitution of the exact reference boundary UVs made all 257 output UVs and all 452 triangle connections match exactly. After correcting the evaluator, a fresh full-file comparison reported 77 of 77 matching face geometries. This comparison uses the shipped reference module; diagnostic coordinates are never passed to production code.

The rational complex sampler also delegates knot-grid filtering and control-node acceptance to the generic reference replay. It no longer selects containment by a shifted UV origin, removes a leading U column for a seven-by-seven grid, or performs a second triangulation to remove first-V-interval candidates. NURBS surface node generation traverses the filtered U/V parameter grid without a coordinate-origin or pole-count condition, and triangle containment test controls candidate insertion directly.

A second full-file audit kept all 77 face geometries matching after removing those restrictions. The same cleanup removes a quarter-turn strip's postprocessing rule that selected a candidate by the fourth iteration and fixed relative UV-layer thresholds. The mesh now retains the live replay result. The existing rational-face geometry regression has been strengthened to compare every face from the fixture in one import, including all eight formerly mismatching faces.

## Pure B-spline fallback removal

The old pure-spline polygon fallback selected boundary and interior quotas from strings of edge pole and knot counts, retried smaller deflections to reach those quotas, and optionally forced alternating rows or uniform diagonals. The normal importer already routes the affected rational surfaces through the general reference range and Delaunay replay. The fallback, its signature map, and its quota-building helpers have been removed.

The reference trace regressions now capture that actual production replay instead of constructing a second mesh from the deleted configuration API. They retain reference classifier, seed, frontier, control-iteration, and final-geometry assertions. The source trace contains intermediate per-edge classifier probes before the final complete wire; single-wire tests compare the final wire record. Full-shape reference traces preserve shared-edge budgets.

For the four six-edge rational faces, captured production replay matches the full-shape reference pre-control and final triangle graphs, with final counts 168/298, 164/289, 169/299, and 169/300. The largest nearest 3D node difference is 9.4e-16. A full public import of the upper mirrored face also matches the shipped WASM's oriented triangle graph; its diagnostic reference output has bit-identical positions and connectivity to the shipped module.

The boundary utility also no longer rotates a six-edge loop by the shortest vertical seam and adjacent connector lengths. Wire ordering starts with the source edge and joins pcurve endpoint pairs. A synthetic connected six-edge wire exposed the old rotation in a failing regression; the generic wire-order result passes after removing that selector.

The migrated classifier assertions exposed an additional wire-orientation difference. STEP face transfer composes the face sense with the boundary orientation, and shape traversal supplies a FORWARD face to the mesh visitor. Ordered wire data therefore reverses both edge visitation and edge occurrences for a reversed wire. The B-spline surface wire sampler now applies that same rule to every supported pcurve wire. It removes a pure-spline-only healer traversal reversal that restored the wrong classifier direction. All four reference complete classifier sequences now agree within 3.4e-16, while every captured seed insertion and both pre-control and final triangle graphs remain identical.

## Circular edge ownership and trim intervals

An existing cylinder branch discarded shared circular points and capped a quarter circle at four segments when its radius was below a fixed threshold. Reference curve tessellator retains the precise curve-level budget independently of the hosting face. The local cap and its radius gate have been removed, and torus fallback edges now use the same precise curve counter. Two code-owned reference regressions exposed five retained points instead of eight before these corrections.

The Rear assembly's eighteen missing-three-boundary-point faces recover their reference counts after removing the cap. Its representative cylindrical face has sixteen vertices and fourteen triangles, an identical mapped triangle graph, and a maximum position difference of 1.43e-13 against the shipped WASM module.

A second reference regression covers opposed circle and cylinder axes. The edge curve adaptor keeps the topological circle's parameter interval; the cylinder's axis changes the pcurve, not the selected 3D half-circle. Four-edge cylinder sampling now uses that stored curve interval and no longer applies the axis sign twice. The separate single-B-spline-rail half-circle exception was consequently removed.

The single-circle cylinder loop now preserves retained B-spline pcurve UVs and the circle's analytic pcurve parameters. On the remaining Rear half-cylinder, ordinary XYZ reprojection differed from reference by approximately 8e-7 in U; evaluating the existing stored B-spline pcurve agrees within 4e-15. The same loop uses the shared-edge model healer's refined samples instead of recomputing the original coarser rail. Four affected SO16NB faces now retain eighteen vertices and sixteen triangles each, with an identical Float32 position set and oriented triangle graph against the shipped reference importer.

## Line-connected B-spline replay

The old two-line connector module was still active on 126 six-edge direct B-spline faces. It recognized a four-by-five pole lattice, selected either twelve or thirteen vertices from an earlier quota sampler, and returned literal UV fractions and triangle arrays. The module and its dispatch have been removed. Direct trims containing lines and B-spline curves that are not already handled by the reference range path now use the existing general wire, NURBS range splitter, and constrained Watson replay.

A reference-output regression compares six differently oriented trims at the default precision and an absolute linear deflection of 0.002. The old tables retained thirteen vertices where reference generated thirty-two, and twelve where reference generated thirty-five. No target vertex count or fixture geometry enters the replacement sampler.

The finer precision exposed a missing endpoint-cache transition in the shared wire sampler's analytic-edge branch. Projected line construction continues a nearby endpoint from the previous edge with projection from the previous UV. A reference projection-point trace showed that the fresh global result agreed exactly with JavaScript, but the cached continuation changed the last two coordinates by approximately 2e-15. The resulting range extrema changed surface-seed arithmetic and later triangle refinement. Analytic curves in the shared wire replay now receive and update the same generic endpoint-cache state already used by B-spline curves and the reference range sampler.

After that correction, both reference surface seeds are bit-identical on the traced trims. All six regression faces match reference positions and oriented triangle connectivity at both deflections, and the full public comparison passes all 1,558 faces in the model containing the formerly templated connectors.

## Reference analytic cylinder wire replay

Two remaining opposed circular bands reached a baseline path that passed a clockwise UV boundary to a triangulator expecting positive winding. The existing analytic wire replay now accepts circular as well as elliptical cylinder trims. It preserves reference curve-storage node allocation, directed boundary links, and classifier order.

Projecting a circle onto a cylinder yields a linear pcurve evaluated at the original circular parameter. Reprojecting sampled XYZ with `atan2` changed one parameter by a binary64 ULP and selected a different diagonal. The analytic wire now uses retained circular parameters. For a projected 3D line connector, the U coordinate of its origin is normalized into `[0, 2pi)` and V follows the line parameter. This avoids joining circle endpoints at positive pi to connector endpoints at negative pi.

A separate compound B-spline cylinder dropped the settings argument when falling back to boundary triangulation. Restoring that argument restores the reference range splitter's unit conversion and metric. A public reference regression compares the complete point set and oriented triangle graph of all three affected faces, and all three pass.

The old open-band fallback also contained a second radius-dependent four-segment cap. A synthetic reference regression retained ten band vertices instead of sixteen before removing it. Both rails now retain the precise reference circular budget.

The broader wire route exposed two dormant half-circle selectors based on neighboring surface types and connector-to-radius ratios. Both could reverse the topological circle's stored parameter interval. They and their unused radial-side helpers have been removed. Reference traces confirm that the selected 3D half follows the curve interval independently of toroidal or planar ownership.

The two additional circular bands also require reference unit-transfer arithmetic. Curve projection subtracts already-transferred curve and surface origins; subtracting in document units and multiplying afterward produced a different V coordinate. Evaluating the line and circle pcurves in working units before returning document UVs reproduces both complete reference triangle graphs.

The shared spherical-circle donor now delegates to the common curve sampler, preserving the source curve interval and circular parameter provenance. Two cylinder faces sharing those circles then differed at only one endpoint UV. Periodic wire shift correction first aligns complete pcurves by the cylindrical period; mesh boundary repair subsequently visits the composed forward-face wire and copies the neighboring line endpoint onto the circular endpoint. Mesh initialization registers those healed pcurve coordinates. The analytic replay now follows that sequence. Both traced cylinder frontiers have all twenty-eight UV nodes bit-identical to reference in working units and identical oriented triangle graphs.

The public regression now covers ten cylinder faces, including the three rail faces previously tested with manually replaced settings. Those old tests changed deflection after `buildMeshingSettings()` had already built shared-edge samples, segment overrides, and working budgets. The public reference import uses a linear deflection of 1.1144827753686493 mm for the complete assembly. The replacement assertions use the actual importer context and compare every retained point and oriented triangle, preserving the original reference counts without freezing a partly updated internal settings object. All ten faces pass against the shipped WASM importer.

## Shared B-spline minimum-point selector removal

The curve-on-surface sampler previously requested eight points when a cubic rail had seven poles, cylinder and torus owners, and small normalized axial and angular spans. Curve tessellation setup instead uses a two-point base threshold for B-splines; edge refinement may explicitly request a larger minimum based on the previous shared polygon. Pole counts, owner types, and these span cutoffs do not participate in that request.

All fourteen matching rails in the investigated assembly already produce the reference eight parameters through the current general tangential-deflection walk. At angular deflection 2, the reference trace for the two opposed rails retains four parameters: 0, 4/9, 13/18, and 1. The old eight-point request caused thirteen retained points. Removing the selector reproduces both reference parameter sequences exactly while preserving the existing fifty-one-vertex, forty-nine-triangle face regression. Explicit minimum-point requests remain supported for the real mesh-repair path.


## Degenerate B-spline boundaries and reference projection control flow

The reference shape healer inserts a degenerate edge when two consecutive pcurves reach different parameters of the same collapsed surface boundary. The wire degeneracy check uses the surface singularity and curve tolerances; degenerate edge repair then retains both UV endpoints even though they share one 3D position. The shared B-spline wire now reproduces that test and inserts the missing parameter-space edge before classifier endpoint healing and mesh-node registration. This removes the separate three-edge boundary reconstruction, forced control insertion order, and related replay overrides from the rational strip path.

The existing PDFN fixture exposed two independent projection differences after the missing edge was restored. Projection continuation from cached UV checks its corner cache before a previous endpoint hint; reusing an already refined hint moved the endpoint again. The shared projected-pcurve factory now gives the reference corner cache the same priority.

A later projected sample landed exactly on an extended iso-curve adaptor boundary. The curve endpoint test selects local second derivative evaluation at the adaptor's complete first or last parameter, including during a smaller C2 interval search. Dropping those adaptor bounds used the cached point evaluation instead. The two candidate points differed by one binary64 ULP, reversing isoparametric curve projection's strict distance comparison. The global curve-root, bracketing, and iso-projection calls now retain the complete adaptor bounds; a selected reference projection-point trace confirms the candidate distance bit-for-bit.

The next trace showed identical surface derivatives, residuals, Jacobians, and initial Newton/boundary steps, followed by a different root. The nonlinear solver continued in the accepted boundary direction and invoked its two-point quadratic/Brent minimum before the next Newton iteration. The former JavaScript loop immediately re-solved the Jacobian instead. The two-parameter solver now follows the reference standard and constrained descent, direction changes, line minimization, objective history, and convergence sequence. It shares the existing reference scalar Brent implementation, with residual-vector objectives for surface roots.

Verification uses complete public importer output against the shipped WASM module. All eight direct/complex affected faces have identical retained point multiplicities and oriented geometric triangle graphs at both the default tolerance and absolute deflection 0.002. The combined face, raw-wire, exact-projection, global-uncertainty, and analytic-projection regressions pass 44/44 tests; the shared curve-intersection reference oracles pass 5/5. These are focused results, not a claim of completed gallery-wide parity.

## Rational wire consolidation and singular range intervals

The rational-strip dispatcher now delegates all supported single B-spline wires to the common reference boundary/range/control pipeline. This removes its five-by-two and seven-by-two pole signatures, half-turn domain gates, fixed boundary triangle tables, stitched-row recurrence, manually rebuilt collapsed wire, fixed interior-count formula, and angular endpoint rejection callback.

To find unresolved intervals, the evaluator first builds interval arrays for both axes of the unrestricted surface. An axis with two poles has no internal subdivision points, so its array falls back to the support endpoints. The evaluator estimates a surface normal at each pair of U and V values from the two arrays. A nonzero status requests midpoint subdivision along both axes. The previous implementation discarded two-pole intervals and applied a relative derivative threshold only to the multiple-knot branch. The generic interval helper now uses the actual interval arrays and the working-unit normal test.

Analytic parameter filter constructs each support constant-U isoline or constant-V isoline before evaluating curve point and tangent evaluation. Evaluating the surface derivatives directly changes the small residual tangent on a collapsed iso and can forbid removal of the wrong parameter row. The filter now extracts the iso curve from the transferred support, keeps full adaptor endpoint bounds, and uses the reference squared supporting-line deflection and angle between directions asin/acos selection. All 26 traced filter steps are bit-identical on each of the two collapsed reference faces, including the reference retained seed parameters. The range and parameter regression set passes 12/12; the affected PDFN face and projection regression set still passes 21/21 after these shared changes.

The remaining fine-tolerance graph difference began at a singular global surface projection. The initial seed, residual, Jacobian, and gradient were identical to reference. The nonlinear solver rejects a Gauss pivot at 1e-9 and then calls singular value decomposition, discarding singular values below 1e-6 times the largest value. JavaScript previously substituted a zero Newton direction, which selected gradient descent and a different parameter on the collapsed boundary. The shared function-set solver now uses the exact reference SVD decomposition and solve after Gauss failure. The traced direction is bit-identical in both components, preserving the first reference zero-distance extremum. Both collapsed faces now reproduce the complete reference geometric triangle graph at default and finer deflection; no endpoint snapping or surface-specific projection rule is involved.

The permanent public regression covers all 43 rational single B-spline wires in the reference assembly at both default deflection and bounding-box ratio 0.0005. All retained point multiplicities and oriented geometric triangle graphs match the shipped WASM output: 87/87 tests pass. The singular root/global-projection regression passes 3/3, and the shared affected-face, degenerate-wire, and curve-intersection regression run passes 22/22 after SVD integration. Direct matrix-oracle verification is documented with the shared SVD helper.

The analytical-filter helpers were subsequently moved into a separate module to keep the grid-control module below 1000 lines. All 28 function bodies and 25 public exports remain unchanged. The bounded range and parameter regression run passes 10/10 after extraction.

## Meshing-job scope at face dispatch

Assembly root enumeration calls shape triangulation for each free-shape label. The importer computes one deflection from that shape's bounds and passes it to incremental meshing. The face dispatcher must preserve the completed job settings and shared-edge maps; reference does not choose a new budget from surface degree, pole counts, edge types, or closed-cap patterns.

The former `resolveOccurrenceScopedFaceSettings()` replaced the active budget and edge maps for selected planar, extrusion, and direct B-spline structures. Its companion predicates included exact two-row and bilinear layouts, long-strip pole thresholds, and particular circular trim combinations. That selector and its supporting predicates have been removed. Both face replay and periodic-owner edge sampling now retain the settings supplied by the active meshing job.

A public sampler trace reproduced the defect at both default deflection and ratio 0.0005: the active reference default deflection was 0.008314497642316327 while the old face selector substituted 0.008641497642316327. The new regression compares the face's actual deflection, average bounding-box size, and gap against a fresh full-shape reference trace; all three tests pass. The focused closed-extrusion, closed/holed-planar, and direct-boundary graph/budget regression run passes 5/5 selected tests, retaining complete oriented geometry and vertex normals where those tests expose them.
