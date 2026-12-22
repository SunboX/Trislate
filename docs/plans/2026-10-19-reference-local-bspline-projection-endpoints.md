# Local B-spline projection at resolution-extended endpoints

The periodic direct-support fine-control regression exposed a mismatch in the local curve projector used by isoparametric curve projection.

## First divergence and reference source

The ordinary original reference meshing pass and the JavaScript importer produce identical 3D projection inputs and Newton updates for the first differing upper-circle interpolation sample. Reference and JavaScript Newton both return `(2.8559236021727257, 1.0000000000000007)`. The subsequent iso-curve refinement differs: an exact matching global extremum at `V = 1.0000000000000004` is replaced by `V = 1` in JavaScript's local fallback. The reference fallback preserves the extended-domain extremum.

Local curve distance search obtains C2 intervals from its curve adaptor. Curve continuity intervals delegates B-spline intervals to B-spline continuity intervals, which replaces the first and last interval limits with the adaptor bounds. For a nonperiodic curve, natural endpoints inside resolution-extended bounds are therefore not additional continuity breaks. The JavaScript local interval builder had inserted those endpoints and forced its root onto an artificial interval boundary.

`resolveReferenceBsplineCurveC2ProjectionAttempts` now keeps interior discontinuity knots while extending the first/last nonperiodic intervals to the actual adaptor limits. Periodic seam behavior remains separate. No topology, connectivity, model identity or target-count rule was added.

## Stored seam-copy arithmetic

The additional coarse-control probe isolated a separate earlier divergence in the stored seam pcurve. The reference original transfer logs show missing pcurve construction making second pcurve by translating the original pcurve by one positive support period. Periodic wire shift correction then moves that copied curve by two negative periods. Translating already sampled original UVs by one negative period skips both coefficient transforms and changes the classifier's tiny seam residuals.

For a singly closed B-spline support, `fixReferenceBsplineWireShifts` now creates that second stored pcurve for the reversed occurrence of a repeated physical edge before repairing the wire. Every coefficient transform is followed by evaluation of the transformed stored pcurve at the retained parameters. The source classifier minimum becomes exactly the reference `-4.219889175706066e-16`; all lower-seam sampled UVs match. The coarse pre-control graph and all three subsequent control graphs now match the reference oracle, with maximum raw UV distance below `3e-16`.

The positive-copy and negative-shift operations must remain separate: their floating-point effects are observable. Physical edge identity and orientation select the reference seam representation; no model, coordinate or meshing count selects behavior.

## Shared circular-owner refinement lifecycle

The placed assembly context exposed an earlier boundary-sampling divergence. The B-spline owner had already refined the upper circle when a later spherical owner inspected the same physical edge. JavaScript inspected the full refined chain; reference pcurve deflection refinement caches the initial node count before the owner loop, then each owner reads only that many parameters from the evolving sorted discretization. Inspecting the full chain introduced four extra samples in the tail.

The generic pcurve split helper now accepts `initialNodeCount` and snapshots that prefix for each owner pass, while preserving all previously retained parameters in its result. The circular-owner caller derives the cached count from the initial curve sampling circle walk. Ascending and descending synthetic cases verify that a later owner refines the evolving prefix and retains the untouched tail. Both cases fail against the previous full-chain loop.

The first owner also retains its authoritative circular parameter on newly split 3D samples. Reprojecting those points through `atan2` changed parameters by a few ULPs and could flip a later cocircular diagonal, including in inch output. Keeping the original parameter matches the reference discretization lifecycle.

An original reference meshing-pass capture in placed assembly context now matches the direct B-spline pre-control graph and every one of its eleven control graphs exactly, including raw double UV coordinates. The shared upper-circle chain has the reference 59 samples, and the direct B-spline has 3016 retained nodes and 5882 triangles.

## Verification

- The existing public fine-control regression changes from 850 nodes / 1634 triangles to the reference 853 nodes / 1640 triangles. `compareReferenceMesh` reports equality for attributes, retained nodes and connectivity under its existing numerical comparison contract.
- An original-pass diagnostic capture matches all eleven control-iteration node sets and triangle graphs; maximum raw UV distance is below `9e-16`.
- New rational and polynomial synthetic curves exercise both natural endpoints, offsets of zero, `1e-12` and `1e-9`, and repeated interior C2 breaks. Projection parameters and points match the compiled reference oracle exactly. Both new tests fail against the previous local-interval condition.
- The focused local-projection, direct analytic-trim compatibility and wire-shift checks pass (7 tests). The public seam regression includes 20 combinations: default and four explicit deflection/angle settings, original and permuted/translated placement, and millimeter/inch outputs.
- Eight existing structured periodic/range checks and the synthetic closed analytic B-spline wire compatibility check pass.
- Additional direct-support probes at absolute deflection `0.15` / angle `0.7` and `0.035` / angle `0.22` compare equal.

The wider `0.07` / `0.7` probe now matches all retained nodes, attributes and connectivity (171 nodes / 290 triangles). The 20-combination public regression uses the actual `linearUnit` option for millimeter/inch output. Its three-test compatibility file passes, including the placed assembly-context direct face. The prefix and basic-fixture guard run passes all 13 tests.

The ten previously failing direct B-spline faces in the public assembly context all pass `compareReferenceMesh` after the shared-owner correction. Counts, normals, positions, connectivity and unused-node retention match; maximum raw position distance is below `4.6e-14` and normal distance below `6.4e-14`. This is a face-scoped check, because other surface families remain under their own gallery audit.

## Authoritative iso-curve projection distance

Exchanging a support's U/V control net, degrees, knots, closure flags and face orientation exposed another projection divergence. Reference and JavaScript Newton return exactly the same first interior seam result, `(0.02271213240398296, -6.6557928185724145e-16)`. Reference `Isocurve projection` then rejects all six projected iso candidates and retains that result. JavaScript instead selected a slightly closer coarse surface-evaluation sample, replacing the seam coordinate with zero before periodic normalization.

The extracted iso poles and compiled `TraceBSplineCurveProjection` result match JavaScript's actual curve projector. The discrepancy comes from comparing that authoritative curve result with the surface samples used to find its starting bracket: curve and surface evaluation can differ by a few ULPs at identical UVs. `projectPointToBsplineSurfaceIsoLine` now keeps the curve projector's point whenever available, matching reference point-to-curve projection ownership of the returned distance. Sampling remains a seed-finding operation.

The transposed public-support regression matches reference positions, normals, connectivity and retained nodes at `0.01`, `0.07` and `0.15` absolute deflection with angle `0.7`. The fine case changes from 860 nodes / 1654 triangles to the reference 862 nodes / 1658 triangles. The new regression fails when the old seed-versus-projector selection is restored through an isolated test loader. The previous seven projection/compatibility checks also pass. This scoped correction does not claim full-gallery or all-parameter parity.

## Paired circular sphere cap

The paired spherical face retained the correct counts but used a separate, older circle projection and polygon triangulation path. Its circle range was recovered from XYZ rather than the transferred curve range, inherited samples were reprojected rather than retaining their parameters, and the two artificial meridians were allocated in wire-loop order rather than physical source-curve order.

The cap now uses the existing generated spherical pcurve evaluator and transferred circular range. Its frontier registers the increasing circle and both physical meridians, then allocates oriented constraints for the pole connector and seam occurrences. The shared reference replay supplies the retained node table and triangle graph, with reference parametric winding.

The meridian's C1 approximation also needed its reference arithmetic history. Fitting an unit circle and later multiplying its poles by the radius changes the coefficients. Reference 3D curve reconstruction fits the document working circle including its sphere center and radius, before the edge location is applied. The new generic spherical meridian builder reproduces all eight degree-seven reference poles and all sixteen retained parameters exactly in the placed diagnostic capture. Natural-bound, periodic-seam and mixed-cap callers share this builder.

The final default cap residual came from periodic normalization. Reference and JavaScript raw sphere parameters and all 23 XYZ interpolation samples match exactly, but repeated nominal-period addition differs from periodic parameter wrapping with its centered interval. The spherical normalization now reuses the existing reference periodic parameter wrapping replay, matching all 23 final UV samples exactly. This removes the last cap's flipped diagonal.

The complete public placed assembly job now passes all three faces, including normals and connectivity: 3347 retained nodes and 6407 triangles. Its previous cap-only residual was ten normal/incidence mismatches at equal counts. All ten paired caps in the default gallery-context audit pass. The public regression includes two complete assembly jobs. The focused spherical guard run passes all 31 tests, including varied synthetic placement, circular wires, pole sectors and mixed trims. The combined seam/meridian run passes six tests. A further whole-job audit passes default inch output and `0.01` / `0.7` absolute control.


## Inclusive periodic range sampling

The placed `0.07` / `0.7` direct-support residual began in the range splitter rather than the pcurve. Reference periodic curve parameter wrapping maps a tiny negative parameter to the inclusive upper support endpoint; modulo wrapping rounded JavaScript to the lower endpoint. Reusing the existing inclusive reference parameter normalizer makes all 120 range chord segment endpoints and distances match bitwise, including the accumulated U length and delta. The whole three-face job then compares equal at 260 nodes / 405 triangles.

## Working-unit spherical projection and single-edge healing

The inch-output `0.001` / `0.39` cap probe exposed four earlier arithmetic lifecycle differences. STEP transfer scales the stored circle and sphere before curve projection onto a surface evaluates and projects its 23-point lattice. Projecting document-coordinate samples first changes angle rounding. The spherical projector now evaluates working-unit geometry while retaining document-coordinate sample positions for the existing endpoint cache. All 23 working XYZ and final projected UV pairs match the original reference pass bitwise.

Periodic wire shift correction also visits a single-edge wire. The reference trace translates its stored cubic poles by a positive period at the closing junction and then by a negative period when centering the wire. The net-zero translation is observable: every one of the 25 source poles becomes bitwise equal to reference only when both operations are retained. The single-circle cap now invokes the shared wire-shift implementation before boundary sampling.

Missing seam repair selects the cut from the oriented pcurve's ending parameter and applies nearest periodic offset against the support's lower U bound. Mesh endpoint healing joins the circle to that generated meridian; it does not round the stored pcurve coefficients. The cap now keeps this distinction, and the range metric measures the transferred working-unit sphere before occurrence placement.

Finally, circular arc sampling appends each parameter before incrementing it by `Du`, then explicitly appends the interval end. Computing each parameter independently as an index times the span changed the shared retained parameters by several ULPs. The cap's initial circle walk now follows the reference accumulation order, reproducing all 36 retained parameters exactly. The combined reference-derived prototype and production path compare equal for all three placed faces at 643 retained nodes / 1087 triangles under the inch custom settings. The public assembly-context regression includes this control alongside default and `0.07` / `0.7` output.

## Closed boundary-iso endpoint ownership

Four other public B-spline faces diverged before the model healer. The reference original pass and source had matching edge parameters, but the source's generated boundary pcurves replaced exact `2π` endpoint representatives with the immediately preceding floating-point value. The later healer then propagated that value into the classifier range, excluding reference continuity parameters and changing the initial surface-node batch.

Isoparametric curve test evaluates the extracted 3D iso curve at both interval endpoints before calling its extrema projector. A source endpoint within linear tolerance retains the exact endpoint parameter; each iso endpoint can be consumed once. The pcurve fit subsequently selects the lower or upper representative of a closed iso from the neighboring projected interior parameter, using the second and penultimate samples. Reprojecting both endpoints independently skipped these decisions.

The shared boundary-iso helper now performs those reference endpoint probes against the extracted curve's reference point evaluation evaluator. Both endpoint-only projection and whole-iso interpolation use that helper. Whole-iso interpolation selects closed endpoint representatives after its interior projection walk. No range bound is rounded or forced, and no seed count selects behavior.

The reference-derived prototype removes all count, normal and connectivity differences on the four affected public faces. Eight isolated controls cover two supports, original and permuted/translated placement, default millimeter and explicit inch deflection. All eight fail with the prior endpoint implementation and compare equal with the reference endpoint lifecycle. A separate three-wire face retains a two-triangle incidence residual and is being traced independently.

## STEP projection fallback and transferred vertex tolerance

The remaining three-wire face had matching retained XYZ nodes but a different outer quadrilateral diagonal. Its first divergence was an unnecessary wire gap repair bend: source changed a stored pcurve endpoint to the midpoint of a small gap, while reference retained the original coefficient and let the mesh model healer choose the neighboring endpoint later.

The shared source vertex-tolerance helper had skipped the responsible 3D curve because `projectStepBsplineEdgeParameter` returned no parameter when its global degree-one extrema search had no root. Reference curve projection solver always continues through its sampled/local B-spline fallback in this situation. 3D edge parameter adjustment then clamps the result to the open bounded curve, and edge construction from a 3D curve measures the retained curve point to update the vertex tolerance. The original reference pass retains parameter one and a working-unit tolerance of `1.2700013963966796e-6` in this case.

STEP edge-parameter projection now invokes the existing reference sampled/local projector after extrema selection and before bounded-curve clamping. The recovered tolerance prevents the false bend; the public whole-model face comparison then reports no differing faces. New deliberately synthetic linear curves exercise both ends, two directions, and three working-unit factors. The fallback regression fails on the prior null result and passes with the reference lifecycle. All seven focused linear and closed-curve transfer checks pass.

## Range geometry conversion factors adjacent to one

A further inch-output probe isolated a four-node planar B-spline face with bitwise-equal classifier UVs and raw retained UVs, but an opposite diagonal. The first divergence was the range-splitter V metric: reference measured `40.00000000000001` and used delta `0.9999999999999998`, while source measured `40` and used delta one. The declared conversion-based unit yields a transfer factor of `1.0000000000000002`.

`buildWorkingRangeSurface` skipped control-net conversion whenever the factor differed from one by at most `1e-15`. Reference STEP transfer multiplies those poles even for an adjacent representable factor. The helper now bypasses conversion only for exact factor one. The regression preserves a conversion-based unit declaration, then compares two public planar B-spline supports under two placements and millimeter/inch output. It fails against the approximate-unit bypass and passes with exact conversion.

The whole default model passes the repository comparator at 9193 retained nodes and 15514 triangles. This additional unit correction reduces inch-output differing faces from 32 to eight and removes the remaining count delta. Those eight incidence/normal differences, and three coarse-control differences at equal counts, still require their own reference first-divergence trace; default equality is not all-parameter acceptance.

The remaining inch-output faces then exposed the same approximate-unit bypass in the tangential-deflection curve builder. The generated cubic pcurve poles already matched reference, but retained curve sampling parameters differed by several ULPs. Comparing the actual working 3D poles showed 88, 80, 7 and 7 differences on the four incident curves when conversion was skipped; multiplying by the declared factor matched every reference pole exactly. The B-spline and ellipse working evaluators now skip conversion only for exact factor one. The whole inch-output face comparison reports no differing faces with this lifecycle. An additional eight public subset controls preserve the conversion-based unit under two placements and two meshing settings; the previous walker fails the new regression and the working evaluator passes it. The three equal-count coarse-control residuals remain separate.
