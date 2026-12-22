# Unrestricted reference NURBS continuity intervals

Surface lookup uses an adaptor for the complete support surface without restricting it to the face trim.
Interval lookup therefore asks for CN
intervals across the underlying support, then clips interval endpoints and any
singular-support midpoints to the meshed face range. The face range must not be
used when classifying the support's continuity.

The previous call treated a trim wholly inside one span as a single CN interval,
even when the underlying surface retained an internal C0 knot. This replaced the
reference interval midpoint with an invented uniform pole-count series. A failing
regression based on a periodic rational band now retains the exact repeated
reference midpoint, and the existing high-degree CN regression remains passing.

The periodic-band caller also dropped its arbitrary 5000-node limit, 16-iteration
limit, source insertion order, triangle rotations, and filtered control rebuild.
It uses the shared reference constrained Watson/controller sequence, including the
original 3D boundary polygon in deflection checks. Those polygon positions can
legitimately differ from evaluating the fitted B-spline at its stored pcurve UV.

Verification: three continuity tests pass; the public reference periodic-continuation
comparison passes. A replay with captured reference boundary UVs, reference boundary
positions and accepted seeds reproduces all refinement stages and the complete
736-node/1347-triangle graph. The live pcurve reconstruction still has a few ULP
boundary differences and several differing diagonals under strict UV comparison;
this scoped correction does not establish complete gallery parity.

Diagnostic evidence remains outside production under `/tmp/comparison-periodic-*`.
