# Reference composite-curve frontier parity

The translated `CURVE_BOUNDED_SURFACE` path must become an ordinary face. It must not choose a row zipper by rail counts, connector dimensions, or a fitted diagonal threshold.

Reference evidence:

- Composite curve transfer returns wire reconstruction, a forward wire. Composite segment senses belong to edges. The synthetic face bound therefore has an explicit forward sense.
- Trimmed curve construction and curve trim assignment apply periodic interval adjustment to circular/elliptic trim bounds before constructing edges. Retaining negative original angular parameters gives identical analytic positions but different generated pcurve coefficients and Delaunay decisions. Line trims retain their numeric interval, including the STEP vector magnitude, instead of recovering it from Cartesian endpoints.
- Wire orientation correction repairs a reversed contractible outer wire before mesh repair allocates its points. The cylindrical and conical frontier replay preserve that lifecycle.
- Wire point collection establishes the range from oriented pcurves before node registration. Mesh generation subsequently merges coincident endpoints with the range splitter's tolerance. Composite segments have no original B-Rep vertex IDs, so cones also require a face-wide UV registry derived from surface parameter resolution along U and V and parameter tolerance calculation.
- Cylinders use the existing reference constrained classifier, and cones use the existing cone lattice and constrained frontier. The former two-rail selector and its fitted `0.003` diagonal threshold were deleted.

The same cylindrical frontier now handles ordinary B-Rep single-wire trims. Original-pass diagnostics on a mixed circle/spline/line trim established identical boundary UVs and splitter metrics in the generic replay; the previous reconstructed-rail route changed connectivity. The common sampler preserves the physical edge-allocation order, oriented classifier pcurves and boundary constraints. Whole-result tests cover default and absolute deflection settings, including unused nodes, normals and oriented triangle connectivity.

The shallow ruled-loop fallback was also removed. Its `0.35` angular threshold and circle/line-count selectors do not exist in the comparison build. Cylindrical parameter scaling always uses the angular step divided by the greater of the measured V length and the V span; cones use parameter scale calculation. The retained-pcurve frontier reaches those physical metrics without choosing a scale from the trim's angular width.

Planar composite faces now use the ordinary planar frontier. Multiwire orientation repair uses the same relative pcurve classifier as NURBS faces before outer-wire selection. Reference diagnostics exposed an observable control-flow detail: conflicting probes set UNKNOWN, but the first probe's infinity comparison still executes and may overwrite it with IN before the other-wire loop ends. The JavaScript replay follows that operation order. The optional `relative_probe` trace records the actual midpoint, classification, and wire IDs.

The diagnostic build `/tmp/comparison-reference-oracle-relative-wire-20261019-072833` was frozen with matching pre-copy, post-copy, and destination hashes. Repo-owned original-pass and final triangle-order controls pass against it.

Validation includes generated cylindrical/conical composite wires with varied radius, height, phase, orientation, placement, unit and angular settings; reversed nested planar wires in both input orders; faceted multiwire controls; intersecting/tangent planar wires; and existing multiwire NURBS controls. The original reference output remains the oracle for positions, normals, complete oriented connectivity, and retained node slots. Gallery acceptance remains pending while other independent residuals are investigated.
