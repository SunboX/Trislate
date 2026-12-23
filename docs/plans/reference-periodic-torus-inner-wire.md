# Reconstructing the inner wire on a periodic torus

[The full-period torus sampler](../../src/mesh/sampler/torus/trimmed-faces/periodic-inner-wire.mjs) reconstructs the missing seam and joins the parameter-space wires before subdividing the surface and building a constrained Delaunay triangulation. Sampling follows curve deflection and the incident surfaces' tolerances. The earlier adjustments based on observed circle and spline sample counts and their quota test have been removed.

Meshing and tolerance validation share [the face's transferred pcurves](../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs). A pcurve describes an edge in the surface's U and V coordinates. Both operations use the same [seam selection](../../src/mesh/sampler/torus/trimmed-faces/missing-seam.mjs) before allocating mesh nodes.

## Preparing the boundary

1. Preserve the full circular rail's line pcurve and original seam phase. Project the companion wire in source order using the preceding curve's two cached endpoints. Analytic projection returns canonical torus coordinates. The chord test then restores the period of the saved endpoint. An extra translation before this step changes rounding.
2. Apply whole-period shifts twice to newly generated pcurves. Edge repair performs the first pass. Creating a missing pcurve marks the wire as changed, triggering another pass during notch repair. Each pass translates line origins or spline poles before evaluating the retained parameters. Compute the join threshold as `period - 0.2 * period`. Combining the two translations or shifting evaluated samples changes the result.
3. Align the companion wire with the opening determined by the rail and face orientations. Construct the empty complementary strip and derive its period from the explicit trim bounds. Rounding can make this period differ from the analytic period.
4. Choose a shared U endpoint when possible. Otherwise select the endpoint nearest zero in the centered period, breaking ties in source order. Compute the seam endpoints on the shifted pcurves. When both periodic representations of a junction lie on the cut, average them. Even a nearly horizontal line can therefore meet the seam at a V value different from its origin.

## Constructing and sampling the seam

[The seam curve](../../src/mesh/sampler/torus/trimmed-faces/pcurves/periodic-pcurve-wire.mjs) follows the placed constant-U circle. Clip its interval to the original surface bounds, then convert the arc to a rational curve with quasi-angular parameterization. Compare the curves at 24 corresponding parameters. Accept the conversion only if all distances are within `1e-5` working units. Otherwise construct a C1 approximation from the seam representation that owns the full rail's curve. Evaluating the general surface instead of the recognized circle rounds small components differently.

The cut determines which circle to split.

- When the full rail supplies the cut, split the [companion closing circle](../../src/mesh/sampler/torus/trimmed-faces/periodic-inner-wire.mjs).
- When a companion corner supplies the cut, rotate the wire at the free interval above the overlapping meridian. Split the [full latitude](../../src/mesh/sampler/torus/trimmed-faces/missing-seam.mjs) into two independently tessellated fragments and preserve both positions in the composed wire.

Use the circle's source parameters for each split. Adjust a copied interval by whole periods about the basis midpoint. A first parameter exactly at the upper endpoint stays there. A larger value shifts back into the basis interval, and the pcurve coefficients shift with it. Accumulate `parameter += step` during circular tessellation and explicitly retain the last endpoint.

Connect nearest endpoints on the [composed wire](../../src/mesh/sampler/torus/trimmed-faces/periodic-inner-wire.mjs), including the closing-circle fragments and both seam pcurves. Healing before the split changes which edge owns a small endpoint discrepancy. Register boundary nodes in curve-storage order and compare them using parameter tolerance in UV space. Distinct periodic coordinates can share a 3D position. The serializer preserves the registered boundary count and compacts unused interior candidates normally.

[Range subdivision](../../src/mesh/sampler/torus/trimmed-faces/periodic-latitude-band.mjs), insertion ordered by coordinate sum and oriented boundary constraints determine the final connectivity. The circle sampler uses the curve and owner-surface deflection checks for open bands as well.

## Two closed latitude wires

[The latitude-band sampler](../../src/mesh/sampler/torus/trimmed-faces/periodic-latitude-band.mjs) uses the same face pcurves, circle polygons, seam tessellation, wire repair and triangulation. These operations replace the earlier fixed row layouts, latitude ratios, forced zero origin and sample-specific refinement rules.

Splitting creates two line pcurves for the seam. Patch assembly offsets the opposite occurrence by one period and corrects the composed wire once on the original torus. Reassignment moves the first occurrence to the trimmed support and leaves its opposite on the original support. When reconstructing the 3D curve, the original indexed representation is visited first. This order determines the phase. The diagnostic event `TORUS_INDEXED_BUILD_PCURVE` reports the selected support, line coefficients and interval.

Preserve the exact half-period tie when centering coordinates. The quasi-angular conversion uses Schoenberg interpolation parameters and a banded solve in homogeneous coordinates. A power-basis conversion can introduce small differences in seam poles that change the Delaunay graph even when all positions pass the geometric tolerance.

## Verification

- Full-period trims (`79b3499ecd01:test/src/mesh/full-period-torus-reference-classifier.test.mjs`) cover different angular and linear deflections, cyclic axis placement, translation and eight generated trims at two settings. They include both cut sources and two placed cases with a companion-selected cut. Comparisons with the release reference build check vertex and normal multiplicities, unused nodes, positions within `1e-9`, normals within `1e-6` and the complete oriented triangle multiset.
- Circle and C1 tests (`79b3499ecd01:test/src/mesh/reference-toroidal-u-iso.test.mjs`) compare the recognized frame and every C1 pole under several placements and verify when rational conversion needs a C1 fallback. Six [cut-selection controls](../../test/src/mesh/reference-toroidal-missing-seam-selection.test.mjs) compare exact U values. Four pcurve controls (`79b3499ecd01:test/src/mesh/reference-toroidal-pcurve-context.test.mjs`) check the owner curves before meshing.
- Two-latitude tests (`79b3499ecd01:test/src/mesh/constant-v-torus-reference-classifier.test.mjs`) check pcurve samples and public geometry for different owners, seam phases, latitude intervals, rigid placements and two meshing settings. The half-period case exercises the order of the indexed representations.

In a placed assembly, bounding-gap validation also needs the retained pcurve. Transform B-spline poles before constructing the curve box so the face receives the correct deflection limit. The focused tests complement the [whole-gallery audit](../reference-parity-audit.md).
