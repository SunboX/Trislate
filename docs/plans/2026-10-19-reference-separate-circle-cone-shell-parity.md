# Separate circular cone wires and shell orientation

## Acceptance

Separate period-open circular wires on a cone must follow reference pcurve healing, missing-seam construction, seam amplification, node allocation and constrained triangulation. Face orientation repaired by shell adjacency must reach the public mesh. Complete oriented face graphs, positions and normals are compared with the checked-in reference importer on public inputs and varied synthetic supports and orientation combinations.

## First divergences and reference contract

The previous cone band path stitched sampled rings. Reference missing seam repair instead makes its two periodic wires contraversal, orients the lower wire toward positive U, selects a common cut and invokes shell assembly. The replacement projects the actual retained physical circle intervals in creation order, retains endpoint projection-cache values and applies the two wire repair period-shift passes. Shell assembly's coefficient translations retain their operation order and the period obtained by subtracting its grid bounds.

The cutting line's parameter interval comes from its intersections with the wires. At a junction, line intersection parameters averages the two adjacent projected endpoints when both lie on the cutting line. A sloped circular pcurve can have a different overall V minimum. Using that minimum as a seam endpoint changed the amplified seam's V coordinates before triangulation. The replacement uses the retained junction interval, then applies seam edge refinement parameter steps.

Reference base triangulation registers physical curve polygons in allocation order, including the two seam pcurves together, while link direction follows the oriented wire. The helper preserves that distinction and supplies the existing constrained Delaunay implementation with reference metric, classifier links and interior lattice.

After these stages matched, an independently varied shell orientation still reversed every public cone triangle. Shell extraction reverses a face when its consumed shared edges have bad orientation, but the source inspector previously published only the resulting traversal order. It now publishes successful reversals as well. Both face and bound flags reverse so the forward working wire remains unchanged. The reference error-face path still returns the original shell without publishing pending reversals.

For a cylinder or cone with two coaxial closed circular wires, raw STEP bound flags no longer describe cumulative shared-edge orientation after missing-seam healing. The shell scan uses the same lower-positive-U/upper-negative-U invariant before composing the face orientation. Other edges keep their transferred topology orientation.

## Verification

Focused tests retain reference complete oriented face-graph assertions for three public conical faces and synthetic variations in rail angle, scale, support placement and independent cylinder/cone face senses. Structural tests cover coherent reversal propagation, input immutability and failed-shell rollback. Existing reference shell-order controls cover disconnected shells, identifier renumbering, mixed senses and polygon loops. Whole-model strict audits remain separate from face acceptance, so unrelated residuals remain visible.

## Retained shared-circle splits on cylinders

The reference original-pass trace exposed a separate upstream sampling divergence on a closed cylinder whose upper circle had an earlier owner. That owner had already split the physical circle at its seam. Although the later cylinder used the same stored line pcurve and splitter metric, sampling the entire circle in one walk carried an accumulated rounding residual into the second physical interval. Reference restarted that polygon walk at the exact retained split parameter. The separate-cylinder helper now reuses the generic earlier-owner cut resolver before adding its own missing-seam cuts. Each physical interval receives its own existing circle sampler budget and parameter walk. The regression compares the complete public face graph at default settings, varied angular/linear deflection and inch output units.

The companion planar cap exposed the same physical-interval contract at mesh repair. Its two retained replacement edges must enter the endpoint connection pass separately. Collapsing them to the original closed circle invoked the reference reader's single-edge rule, which copies the terminal UV onto the first endpoint; the reference two-edge rule preserves the first interval's endpoint instead. The analytic planar helper now heals the retained physical chains before rebuilding its original-edge metadata. Allocation reverses replacement order only when the working wire reverses, independently of each occurrence's increasing/decreasing curve direction. Focused controls retain the previous two-hole, closed-spline and periodic-seam behavior.

Face boundary repair additionally guards each join by topological connectivity with both stored neighbors. A physically split edge can remain in increasing-parameter allocation order while its occurrences are reversed. Shape traversal's wire order check runs on the expanded physical wire before healing; its result can differ from allocation order. The planar helper supplies original vertex IDs and generated split-vertex identities, and the shared healer skips disconnected physical occurrences exactly as reference does. Callers without this optional topology metadata retain their established behavior. Using the allocation sequence directly as the healer sequence incorrectly merged distinct nodes in a bracket control. Reference endpoint snapshots confirm the expanded wire order check sequence used by the replacement.
