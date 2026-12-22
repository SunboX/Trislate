# Reference planar B-spline control-hull bounds

The planar wire classifier now obtains B-spline bounds from the trimmed control
hull used by 2D curve bounds. It continues to use the sampled polygon extent
when choosing the infinity point. Other analytic curve bounds are unchanged.

`reference-planar-bspline-bounds.mjs` implements planar B-spline bounds calculation
and the relevant 2D B-spline trimming operations: reference domain
clamping, knot-coincidence tolerances, periodic origin rotation, unperiodization,
and contiguous control-pole extraction. `reference-bspline-knot-insertion.mjs`
ports the simultaneous B-spline knot insertion, local knot vector construction, de Boor recursion and
control point lookup arithmetic. Rational coordinates stay homogeneous across both trim
insertions. The final division by each control point’s weight restores Cartesian coordinates. Constant weights follow the
reference polynomial branch. Single-point periodic ranges unfold knot wings
without altering the original rational coordinates.

The existing reference `TracePlanarCurveProjection` diagnostic accepts an optional
`traceBounds: true` branch. It calls 2D curve bounding box expansion directly and returns
the bounds and a reference copied-and-segmented curve's poles, weights, knots and
multiplicities. It does not change ordinary projection requests or `dist`.

The permanent regression compares 2,514 arbitrary reference bounds bit-for-bit:
polynomial, rational and constant-weight curves; degrees 1 through 7; varied
interior knot multiplicities; periodic and unclamped curves; full, partial,
near-knot and single-point ranges; and affine parameter domains. Invalid
descriptors and reference empty trims return `null` without mutation.

A synthetic quadratic wire regression demonstrates the classifier difference:
the sampled vertical extent is about 2.99, while the reference trimmed control-hull
bound reaches 4.92. The bound is checked against the compiled reference call in
both wire directions; the sampled infinity extent remains unchanged. The
focused batch also retains actual STEP transfer, wire orientation, scalar
projection and diagnostic-scope regressions: 15 tests passed.

## Geometric operations

- 2D curve bounds include initial evaluation, point and B-spline bounds, and box expansion.
- 2D B-spline operations include rationality checks, knot insertion, segment extraction, periodic origin shifts, and conversion to a nonperiodic spline.
- B-spline curve evaluation: knot span lookup, control point count, de Boor recursion, local knot vector construction, control point index, de Boor setup, control point lookup, knot insertion, and conversion to a nonperiodic knot sequence.
- B-spline curve arithmetic and polynomial evaluation: homogeneous conversion and coordinate division.
