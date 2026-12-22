# Finite B-spline natural-face meshing

Standalone B-spline surfaces transferred from STEP `GEOMETRIC_SET` items now use their natural
parameter-domain boundaries and the shared NURBS meshing pipeline. The previous path selected a
uniform grid from control-point counts, capped each axis at 128, and ignored the requested B-spline
meshing tolerances.

The replacement follows these reference operations:

- Face initialization constructs the exact constant-U isoline and constant-V isoline boundary curves and linear pcurves.
  The generated wire orders U-min reversed, V-min forward, U-max forward and V-max reversed.
- The tangential deflection sampler evaluates each three-dimensional iso curve, and
  pcurve deflection refinement checks its surface-space midpoint deflection.
- NURBS parameter subdivision derives continuity parameters, filters their minimum spacing, and
  applies the coupled analytical U/V insertion and removal passes.
- The shared reference Delaunay replay inserts the complete seed set and runs the reference maximum of
  eleven deflection-control passes. There is no fixture-specific target or output-size quota.
- Natural UV nodes remain distinct when a seam or folded surface maps them to coincident XYZ
  coordinates. Exported normals follow the existing indexed triangulation normal computation.

Tracing the natural iso curves also exposed a general curve-tessellation precision error:
curve parameter step estimation compares tangent, second derivative and normal magnitudes
against linear tolerance (`1e-7` in working units). The JavaScript implementation
used `1e-9`. On almost linear polynomial spans, numerical second derivatives around `1e-9` therefore
triggered erroneous curvature steps. The corrected threshold reproduces the traced iso-parameter
sequences exactly.

For angular control, the mesher computes first derivatives on the underlying B-spline surface
and compares the normals at the link endpoints only when both estimates return status zero.
The evaluator locates the knot span and applies Böhm’s algorithm in degree order. Its machine-epsilon knot tolerance can select the following span
when a parameter lies one floating-point value below a repeated knot. A strict basis-span lookup
can select the other side of a C0 crease and miss an angular split. The JavaScript controller now
uses the same raw first derivative path and regularity thresholds in working units. The existing raw second derivative
evaluation remains the default for other consumers.

## Verification

The archived B-spline regression (`79b3499ecd01:test/src/mesh/geometric-set-bspline-parity.test.mjs`) compared the serialized vertex counts,
positions, geometric triangle connectivity and normals with a fresh checked-in WASM import. It
covered a historical multi-span surface at explicit tolerances and an independent synthetic cubic
surface, including rotation, translation, non-unit scaling and finer deflection.

`test/src/mesh/bspline-tangential-step-tolerance.test.mjs` exercises the precision threshold
with a synthetic nearly linear quadratic span, including conversion to different working units.
`test/src/mesh/bspline-reference-normal-knot-side.test.mjs` checks adjacent floating-point values
at an independent bilinear C0 crease and regularity after conversion to working units.

For the historical large surface at absolute linear deflection 1 and angular deflection 1, both
implementations retain 51 boundary nodes and 9 surface seeds, produce 60 pre-control nodes and 67
triangles, and finish with 463 vertices and 873 triangles. The pre-control and final UV triangle
graphs match, as do all eleven candidate-batch sizes. Seven other finite B-spline surfaces in the
same representation now match reference triangle counts.

At default tolerances, the dense historical surface now matches all 35,806 reference UV nodes exactly
and all 71,520 reference triangle connections. All eleven reference candidate-batch sizes match:
140, 199, 361, 532, 824, 1,243, 1,971, 3,161, 5,316, 8,733 and 13,132. The fresh checked-in WASM
regression also compares complete serialized geometric connectivity, positions and normals.
Triangle allocation order is not asserted by this geometric comparison.
