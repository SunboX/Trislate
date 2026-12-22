# B-spline wire healing before tessellation

In the comparison build, edge curve repair installs each face's curve-on-surface representation. Wire intersections, shifts, endpoint tolerance checks and wire gap repair then inspect those continuous curves. The tessellator discretizes the healed intervals later. In the serial STEP importer, successful pcurve preparation now supplies oriented endpoints to topology repair. The mesher still computes the shared 3D polygon, interior parameters and owner UVs from the final ranges and stored pcurves.

The endpoints use the same projection continuation and physical adaptor bounds as the tessellator. A shared split can produce a trim endpoint inside the original spline's knot domain. The 2D evaluator computes that endpoint with the trimmed interval's local polynomial. The regression compares each split piece directly with the diagnostic build’s topology trace.

Once trimming has determined the limits in working units, the builder applies them to the shared edge’s curve representations. The JavaScript importer now records both the original working-unit limits and their document-unit equivalents on every occurrence. This lets edge tessellation use the accepted cut after a previous vertex replacement retained an earlier interval. Shared-wire regression (`79b3499ecd01:test/src/mesh/reference-bspline-shared-wire-healing.test.mjs`)

To detect a gap, the repair pass inspects adjacent edges and their common vertex. It applies the accepted tolerances to those edges and vertices. A private wire traversal can use its current maps whenever all incident tolerance values match the original wire-stage values. Changes to a local tolerance still require the exact retained curve, interval and endpoint check before replaying the chronological snapshot.

Conical wire replay reads the original edge and vertex tolerance maps directly. During a private import those wires can omit the B-spline replay’s serialized pcurve key. This eliminated 255 unused keys totaling 796,923 UTF-16 code units in seven measured imports. Generated conical seams with reversed edges and rotated frames retain identical reference geometry in millimeters and inches. [Regression test](../../test/src/mesh/reference-lacking-pcurve-tolerances.test.mjs)

Refinement of intersecting polygons revisits the existing pcurve owners. The private checker can share the linked input geometry for a supplied pcurve and the stored transfer record for a generated pcurve. The generated representation produces a fresh working curve for every repair. Mutable topological occurrences, shared ranges, evaluator identities and tolerance maps remain independent. Standalone snapshots and caller-owned mesh jobs continue to copy the supplied pcurve graph.

While reparameterizing a pcurve, the importer uses one surface evaluator to test correspondences and measure candidate curves. Only the 2D curve changes between candidates. A private repair now retains the surface's point evaluation polynomial coefficients for that lifetime, including the measurement of the replacement curve. Endpoint derivative adaptors still select their own trimmed patches.

Focused default imports matched every public WASM scalar, including signed zero, for LQFP64, rear, st203-bapl, teampart and M8. An isolated comparison of endpoint preparation against full tessellation covered 7,041 wire records from LQFP64, rear and st203-bapl. Their pcurve descriptors, endpoint parameters, UVs and positions agreed through the initial, shifted and final healing stages. An alternating Node comparison of st203-bapl with one warmup and three measured imports per variant put the median time for its 16 shared parameterization repairs at 1,310 ms before the change and 441 ms with the repair-owned adaptor.

## Nonperiodic conics on B-spline supports

A parabola or hyperbola retains its oriented edge discretization parameters when the support is a B-spline. The importer now evaluates its stored or generated pcurve at those parameters. Topology repair reads the endpoints first, and the shared B-spline wire path subsequently applies the reference orientation, NURBS range splitting, node allocation and deflection control. This also covers equivalent straight rails described by STEP lines or degree-one splines.

Generated curved and planar supports exercise both conics, swapped surface axes, reversed orientation, multiple degrees and physical units. The regression compares the complete ordered surface-node batch with the instrumented mesher and the final public geometry with the distributed WASM reader.

## Signed zero in curve evaluation

Loading an unweighted pole adds positive zero to each coordinate. This converts an input coordinate of `-0` to `+0` before the spline arithmetic begins. A rational span loads each coordinate by multiplying it by its weight, which preserves the sign of a zero coordinate with a positive weight. The same loading rules apply to direct curve evaluation, local derivatives and cached span coefficients.

The regression queries the compiled planar and spatial adaptors at trim endpoints, repeated knots, interior parameters and parameters outside the trim. It compares the returned coordinates and derivatives with signed-zero-sensitive equality across degrees one, two, three and five, including uniform and varying weights. [Reference spline regression](../../test/src/mesh/reference-bspline-working-pole-signs.test.mjs)
