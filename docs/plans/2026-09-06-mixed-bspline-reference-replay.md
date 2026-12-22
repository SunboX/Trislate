# Mixed B-spline cap triangulation

Small mixed circular/B-spline trims now use the same staged mesh construction as the geometry kernel:

1. Sample and heal edge pcurves; preserve classifier perimeter order separately from edge-node allocation order.
2. Generate the NURBS range-splitter parameter product at full precision.
3. Insert all candidate surface nodes through scaled Watson replay, retaining reference frontier rejection.
4. Run deflection control until its geometric candidates are exhausted, then serialize the surviving nodes in edge-allocation order.

This replaces the cap triangle tables, their boundary-slot permutations, the fixed cap interior count, and the circular-radius signature in dispatch. The surrounding compact surface specialization remains structural; neither the radius nor any model identifier selects the mesh.

The reference algorithm is Delaunay triangulation / Delaunay vertex insertion and deflection-controlled Delaunay refinement, with NURBS parameter subdivision generating the surface nodes. Diagnostic output-face traces were collected with `tools/inspect-reference-step-trace.mjs --faces=... --full-shape`; Output selectors preserve the ordinary per-label meshing context; isolated source-face selection can change the root deflection budget and shared-edge ownership. The diagnostic output records verify their corresponding STEP source identifiers. For the inspected caps, the diagnostic normal import and checked-in dist WASM have identical node counts and triangle connectivity, with maximum coordinate differences below 6e-8 from their serialization precision.

`complex-bspline-reference-replay.test.mjs` (`79b3499ecd01:test/src/mesh/complex-bspline-reference-replay.test.mjs`) compares the reconstructed faces directly with checked-in dist WASM at both default and finer linear deflection. It checks retained points and the complete triangle graph, so changing deflection can change the mesh without a predicted cap vertex budget.

## Direct mixed trims

Direct STEP B-spline surfaces now use the same continuity-interval range generation as complex entities. Reference NURBS sampling initialization operates on surface continuity and does not distinguish these STEP representations. The previous direct path derived candidate parameters from trim bounds, then selected a hard-coded `7,4,2` column profile, required six retained seeds, stopped at 29 interior nodes, and flipped a boundary sliver afterward. Those quotas, the grid-count fallback, and the signature-based boundary simplification tolerance have been removed.

The shared reference wire/range/deflection replay reproduces the four existing mixed direct trims at default deflection. A regression also changes absolute deflection to 0.0009: the old quota path returned 60 vertices where dist returned 61. During that comparison, a second discrepancy was isolated to analytic edge parameters. The projected pcurve poles matched reference, but the sampler recovered interior parameters by rescaling their ratio between rounded STEP endpoints. Since retained interior points already lie on the discretized basis curve, their recovered basis parameter must be preserved; only endpoint nodes use the stored edge range. The corrected sampler unwraps interior parameters to that range without ratio rescaling.

The regression also compares the public `ReadStepFile` result. The reference replay explicitly enables retained edge-boundary sampling when entered through baseline direct-face settings; otherwise that dispatcher flag suppresses wire replay and incorrectly falls through to the old grid sampler. The direct sampler and public import must both match dist at each tested deflection.

## All-spline direct trims and obsolete column budgets

The small six-edge all-spline direct path also used a quota derived from the control-point row and column counts. That could retain the expected default counts while placing interior nodes differently from reference; reducing linear deflection made the path return an empty sample. It now uses the same wire/range/deflection replay without boundary, interior, or triangle quotas.

Reference wire traversal and directed mesh constraints have separate orientations. Meshing keeps material to the left of frontier links; the single-loop replay therefore presents a counter-clockwise constraint perimeter, preserving the first node, even when its classifier traverses clockwise. The wire helper separately follows the face/bound orientation before reference pcurve junction healing. Both decisions matter: reversing only a finished loop cannot recover endpoint values copied from the wrong neighboring pcurve.

The removed structured strip fallback left its fitted width/depth counts, seam segment factor, interior-column multiplier, and boundary simplification helpers unused. Those helpers and their exports/imports have been deleted. The remaining all-spline polygon boundary call now consumes reference retained edge samples; the generic adaptive surface column and periodic-surface UV column utilities remain in use.

`small-pure-bspline-reference-replay.test.mjs` (`79b3499ecd01:test/src/mesh/small-pure-bspline-reference-replay.test.mjs`) checks physical vertices and complete triangle graphs against checked-in dist WASM at default and absolute 0.002 deflection, including differently oriented copies of the same trim structure. A count-only check had missed the original default interior point deviation of 0.038.

The initial directed frontier must be completed before inserting the range-node batch. Reference Delaunay triangulation adjusts the boundary before surface node insertion; deferring that adjustment until after seed insertion lost a nondegenerate frontier triangle at fine deflection. The shared replay now explicitly uses initial frontier adjustment and omits the deferred adjustment.

A second fine-deflection divergence came from the generic surface projection root, before meshing. Reference and JavaScript had identical grid seeds, second derivative values, residuals, Jacobians and first Newton steps. The nonlinear solver then changed to gradient descent when Newton reduced the residual objective insufficiently while the gradient remained large. Replaying that progress predicate and the reference direction step scale reproduces the retained pcurve endpoint exactly. Projection-point trace scopes now propagate an explicitly selected target into the lower extrema and root diagnostics without changing solver arithmetic or ordinary import output.

## Remaining complex mixed trims

The former three-, four- and five-edge shoulder branches also selected boundary and interior quotas from control-pole counts, then used corner-tagged triangle tables or filtered seed columns. Those branches and their helper chain have been removed. Every single mixed circle/B-spline wire on a complex B-spline surface now enters the same reference replay. The regression covers all 28 previously specialized trims at default and absolute 0.0009 deflection, comparing retained points and complete triangle connectivity directly with checked-in dist WASM. The former five-edge route already misplaced a default interior point by 0.000114 despite retaining the expected counts; the generic replay matches all 56 face/deflection comparisons.

Boundary and reference trace tests now obtain their classifier samples from the production reference wire replay. Their seed replay uses the complete NURBS range-node batch instead of reproducing the removed alternating-row and fixed-column selections.

## Periodic analytic edge parameters and trace scope

The generated pcurve must use the same retained analytic edge range as 3D discretization. Reference point-to-curve projection delegates circle projection to analytic point-to-curve distance extrema, which converts linear tolerance into an angular tolerance by dividing by the working-unit circle radius. The pcurve builder previously used a fixed angular seam window and a second window after selecting a straight UV chord. It now shares the reference circle projection with the 3D edge path and has no post-selection seam override or forced uniform resampling. A scale-changing synthetic regression distinguishes the radius-dependent rule from a fixed angular threshold. Reference classifier checks expose the former approximately 2.4e-8 UV discrepancy even when the final physical mesh happened to keep the same connectivity.

Accepted projected chords now share the reference representation rule: 2D line when the chord length matches the source parameter span within parameter tolerance, otherwise a degree-one B-spline. The line evaluator preserves reference origin/direction arithmetic. Retained circular sample parameters feed the pcurve evaluator directly, as in 2D edge tessellation; immutable sample metadata avoids recovering an angle from rounded XYZ. Untracked donor points use reference analytic projection in working units. An existing-trim regression checks the retained parameters and evaluated UVs bit for bit against the reference trace.

Reference classifier traces include per-edge fragments followed by the completed wire. Tests compare the final wire and request output faces in the full shape so the public root budget and shared-edge owners remain active. CK regression settings likewise come from the completed public meshing job rather than recomputing the earlier topology-only budget. Source/output identity is checked before any face-local comparison.

## Direct line/B-spline dispatcher cleanup

The earlier compact five-edge dispatcher still overrode the generic replay using control-lattice dimensions, normalized line lengths, boundary quotas and fixed interior counts of three, four or nine. At absolute 0.002 deflection, a two-line trim retained the old 15-node/22-triangle mesh while reference retained 77 nodes and 141 triangles. These samplers and their dispatch entries have been deleted so the existing reference range and mixed-wire replay decide the mesh from geometry.

The adjacent four-edge strip helper also required nine boundary nodes, two seeds and thirteen interior nodes, built a custom two-seed triangle fan, and fell back to a fitted 22-node/33-triangle mesh. Its entire helper module is removed. The unused compact rectangular sliver path's fixed two-by-two interior grid and 8-node/10-triangle gate are removed along with their boundary projections. Generic surface-control-center consumers now import that utility directly rather than through the removed sampler collection.

A reference probe covers all 128 previously selected five-edge trims at default and absolute 0.002 deflection: all 256 generic replay point sets and complete triangle graphs match checked-in dist, with maximum coordinate deviation below 2e-14. `direct-line-bspline-reference-replay.test.mjs` (`79b3499ecd01:test/src/mesh/direct-line-bspline-reference-replay.test.mjs`) also sends selected five-edge trims and all sixteen related four-edge strips through `sampleFace` and the public serializer at both precisions. Serialization is part of the rendering comparison because reference recomputes indexed triangulation shading normals from the final graph, while sampler surface normals orient triangles.
