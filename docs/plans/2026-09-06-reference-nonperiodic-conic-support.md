# Reference nonperiodic conic support

STEP `HYPERBOLA` and `PARABOLA` edge curves previously failed topology extraction. A face containing
either edge was discarded before meshing. The generic curve pipeline now describes, evaluates,
projects and samples both analytic conics, retaining their STEP placement and signed trim range.

## Conic transfer and sampling

- Hyperbola construction and parabola construction: placement and semiaxis/focal length transfer.
- Second-order hyperbola evaluation, hyperbola parameter recovery, second-order parabola evaluation and parabola parameter recovery: analytic
  points, derivatives and inverse on-curve parameters.
- Hyperbola and parabola bounds include the support points used by the
  global shape bounds. Endpoint-only hyperbola bounds omit the vertex and change meshing tolerance.
- Curve tessellator: four retained points for conics and the existing generic
  tangential deflection sampling walk. Hyperbola parameters remain dimensionless; parabola
  parameters scale with length units.
- Revolution basis transfer preserves spline/periodic/hyperbolic
  parameters and scales line/parabola parameters. Spline revolution bases carry poles, not an origin.

The new synthetic STEP tests compare sampled coordinates, vertex/triangle counts, and the compare
page's face geometry metrics against `dist/comparison.wasm`, covering both conics, negative
trims, explicit typed trim parameters, reversed traversal and centimeter input. The default cap's
coordinates differ by at most 4.44e-16; planar diagonal connectivity remains a separate reference
triangulation concern. Separate revolution transfer tests cover line, ellipse, hyperbola, parabola
and B-spline bases. No bundled-model identifiers or sample coordinates appear in production rules.

As a topology capability check, all 668 faces of the bundled AP203 closed-shell example are now
retained; 202 were previously dropped for these unsupported conic curves. This is evidence of
restored topology, not a claim of exact rendering parity for that entire model.

On a cone, projected line construction carries the preceding edge's two
projected endpoints into the next projection. The retained U may exceed one period on a wire
crossing the natural seam. The ellipse, hyperbola and parabola samplers read and publish those
working-unit endpoints in curve order. They evaluate the transferred 3D curve bounds before looking
up a seed, including length-valued parabola parameters. Periodic wire shift correction subsequently
translates the stored coefficients when it recenters the wire. Those two translations affect
floating-point rounding and the cone range splitter's interior lattice.
