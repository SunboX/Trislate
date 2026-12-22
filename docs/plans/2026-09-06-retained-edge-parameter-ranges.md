# Retained edge parameters after topology healing

Reference 3D edge sampling stores the tessellator's parameter and the topological
vertex position separately at each endpoint. The 2D tessellator then evaluates the owning pcurve at
that retained parameter. A topology repair intersection cut can therefore retain a short curve interval
while its shared topology vertex is far from the curve endpoint. Reprojecting that vertex loses
the cut and changes both the edge polygon and the planar classifier.

`transferredParameterRange` records the increasing interval in the underlying source curve's
parameters. `curveMatchesEdgeOrientation` determines traversal order. Line parameters are in
source length units and use the normalized transferred 3D line direction; B-spline and
circular parameters retain their original domains. The central accessor validates and copies
the range without mutating transfer data.

The reference tangential-deflection samplers now consume explicit intervals before endpoint
projection. Positions-only donor polygons cannot override an explicitly cut B-spline interval;
parameterized retained polygons remain reusable. Circular evaluation accepts both retained
parameters explicitly, since projecting the moved last vertex would otherwise replace the end
of the interval. Ellipse and nonperiodic conic entry points follow the same contract.

For planar B-splines, projected curve fit projects each pole with plane projection
before constructing the 2D B-spline. The JS planar pcurve helper follows that operation order.
Healed planar wires preserve raw edge sample chains, run the mesh model's UV endpoint healing,
and collect each oriented edge's first sample while omitting its final shared endpoint. Raw and
healed chain metadata are available separately for reference frontier-node allocation.

The existing staged STEP line direction normalization was moved unchanged into the boundary representation layer
so both topology transfer and meshing share STEP line construction behavior, including non-unit
STEP vector magnitudes and source-unit scaling.

Verification includes forward/reverse cut B-spline and circular intervals with intentionally
moved topology endpoints, planar retained line UVs with non-unit STEP vectors, and range
validation. Related reference oracle checks cover projected analytic pcurves, planar shared
B-spline discretization, precise circular owner refinement, and nonperiodic conic sampling.
The public AP203 topology audit separately exercises propagated shared-edge cuts in a complete
transferred shape; these focused checks are not a claim of gallery-wide parity.
