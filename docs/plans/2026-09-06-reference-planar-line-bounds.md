# Reference planar line bounds

Faceted STEP boundaries can deviate slightly from their declared plane. Reference
polygon loop transfer projects each line to the plane, normalizes the 2D direction,
and retains the original 3D arc-length range. Edge validation measures the resulting
curve/pcurve deviation and retains `maxDistance * 1.00001`; shape bounding box expansion includes that
edge tolerance in the whole shape's bounding-box gap.

The generic JS tolerance path now includes generated planar straight-line pcurves, including
synthetic edges from `POLY_LOOP`. Because both curves are affine, their maximum deviation lies
at an endpoint. The calculation includes tangential error from the retained 3D parameter range,
and preserves the line origin established by the first owner of a shared polygon endpoint pair.
Explicit stored pcurves continue through their existing validation path.

A synthetic displaced quadrilateral was traced through the compiled reference library. Its maximum
edge tolerance is `0.00200002100000775`. Regression tests cover that tolerance, coplanar edges,
shared reversed owners, and the whole-shape reference meshing budget of a bundled faceted example.
The latter now reproduces `0.13775616394192966` exactly instead of `0.13775465909195997`.
