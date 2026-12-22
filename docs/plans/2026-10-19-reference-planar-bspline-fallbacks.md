# Reference planar B-spline fallback sampling

## Reference behavior and removed divergence

Curve tessellation setup delegates B-spline edge discretization to
tangential deflection sampling. The retained edge parameters follow continuity,
geometry, angular deflection and linear deflection. The host wire's edge count,
control-pole count and the presence of one particular hole representation do not
prescribe a boundary-node budget.

The older compact planar fallback accepted only eight-edge spline wires with
specific seven-pole rails and a thirteen-pole inner curve, then required exactly
thirty boundary positions. Another planar fallback selected five-pole curves and
removed exactly one sampled node. Both rules have been deleted, together with
the unused ownership/count classifiers and obsolete dispatcher exports.

Supported planar wires containing B-splines now use the existing reference planar
pcurve wire replay when their face orientation is available from the bound or
an unambiguous matching owner. The fallback retains the reference tangential
curve walk when face context or analytic pcurve provenance is unavailable. It
does not infer face orientation from a recognized trim layout.

The reference wire replay carries UVs in transfer units. Its classifier and edge
allocation metadata are converted together to document-coordinate UVs for this
fallback's existing contract. Retained curve parameters and 3D source positions
are preserved. The separate face-level reference orientation repair remains
responsible for reversing an outer wire before triangulation.

## Verification

- A new direct fallback regression first failed on a supported three-edge
  quadratic spline wire which the old ownership selectors rejected.
- The replacement is compared with the checked-in WASM oracle for complete
  positions, normals and oriented triangle connectivity. Controls vary wire
  sizes, spline degrees, face orientation, available owner context and a 25.4
  unit conversion. Separate public controls vary relative hole orientation and
  wire order.
- Existing planar relative-orientation and tangent/secant wire tests are run
  alongside those controls.
- The SMD public reference graph remains a control for shared planar/extrusion
  geometry; its existing closed-extrusion and changed-deflection reference tests
  are also exercised. Historical isolated sampler count expectations are not
  changed to preserve the removed quotas.

These checks cover the scoped fallback replacement. The complete consolidated
suite and both complete compare galleries remain separate acceptance evidence
for the overall parity task.
