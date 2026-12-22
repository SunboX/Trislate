# Reference B-spline wire orientation

The signed area of a wire is computed from samples of the 2D curves on its surface.
Each edge has a separate evaluator. At the adaptor bounds it evaluates the
local B-spline; between them it evaluates the cached span polynomial. Direct
2D B-spline curve evaluation can round differently, and those differences
can change the sign of a nearly zero wire area.

The wire-orientation preparation uses the corresponding adaptor evaluation
with the edge's own parameter bounds. Each prepared edge has a separate cache
identity, matching the lifetime of the 2D curve evaluator and preventing
coefficients from a previous call from being reused after an in-place pcurve
edit. Other callers retain their existing cache identity.

The focused regression uses synthetic control points and reference
signed wire area results for forward and reversed wires, then edits a
pole in place. Additional reference 2D adaptor comparisons exercised polynomial,
rational, periodic and trimmed curves.

Unused boundary-template helpers were removed; shared edge points continue to
come from the shared 3D and 2D curve samplers.
