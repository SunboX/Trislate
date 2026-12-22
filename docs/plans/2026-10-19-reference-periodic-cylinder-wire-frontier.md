# Periodic cylinder wire composition

`reference-periodic-cylinder-wire-frontier.mjs` replaces the separate circular rail implementation and the former multi-bound classifier module. The removed module selected layouts, slot cases and diagonal changes using curve/edge counts and sampled topology. The replacement accepts stored straight pcurves generated from supported analytic curves, then follows the periodic wire geometry.

## Reference contract and first divergences

- Fit the projected line in the transferred coordinate system. Missing-seam projection now forwards the working-unit settings and the retained line interval through `resolveCylinderPcurveDomain`. Previously that caller rebuilt an inch-output pcurve in document millimeters: a reference common endpoint U of `2.586943648891447` became `2.586943648891449` before seam selection.
- Periodic wire shift correction translates complete pcurve coefficients. The two calls made after creating pcurves remain distinct, including their floating-point operation order. Earlier-owner physical circle cuts remain separate intervals.
- Wire validation recognizes a periodic winding using its reference ten-percent-of-period condition. Missing seam repair makes the periodic wires contraversal, puts the lower rail in positive U, and orients contractible wires as holes.
- Wire splitting along a line uses an intersection tolerance of `1e-10` for segments on the cutting line. Such a physical segment cannot choose its period copy from its midpoint: rounding near the half-period tie placed reference right-side meridians on the left. The repaired wire orientation supplies the material-side invariant. Material lies to the left of each traversal, so an increasing-V meridian occupies the right period boundary and a decreasing-V meridian occupies the left boundary.
- Odd cutting-line intersection groups delimit artificial seams. Even groups cancel existing physical boundary segments. Line intersection parameters junction averaging is retained in working UV coordinates.
- Edge range copy normalizes physical circle intervals into the natural period and translates the opposite pcurve coefficients. Each replacement interval restarts circular arc sampling's repeated parameter addition. Existing topology vertices keep their original 3D coordinates; new cut vertices are evaluated on the surface.
- Missing seam repair constructs a rectangular trimmed surface with upper V equal to `lower + (upper - lower)`. `buildCylinderRangeScale` now optionally accepts those explicit reference geometric bounds and applies parameter range update: periodic spans are capped, while overlapping nonperiodic ranges are clamped. Existing callers without a repaired domain keep their previous behavior.
- Physical wire ordering and the existing reference mesh repair precede shared node registration and Watson/frontier replay. All allocated frontier slots are published through `retainedBoundaryVertexCount`, including slots left unused after reference frontier adjustment.

The relevant operations are face repair (wire validation, missing seam repair), shell assembly (wire splitting along a line, span classification, shell wire collection), edge construction (edge range copy), tangential deflection sampling (circular arc sampling), and surface parameter subdivision (range update). No fixture identifier, target count, prescribed diagonal or output template participates in production selection.

## Validation

The focused acceptance bundle passes 36 tests, comparing reference positions, normals, complete oriented connectivity and unused-node retention. It covers complete Socket imports at default/custom/inch settings, five Daratech cylinder faces at three settings, synthetic compound rails with varied radius, phase, placement and face orientation, synthetic preceding conical apex owners, retained earlier-owner circle cuts, shared planar/cylinder circles, and the exact working-unit seam endpoint.

The test files are `compound-cylinder-seam-reference-parity`, `periodic-cylinder-pcurve-frontier-reference-parity`, `conical-apex-predecessor-reference-parity`, `separate-circular-cylinder-owner-split-parity`, `multi-bound-cylinder-shared-circle-parity`, and `reference-missing-seam-cylinder-working-units` under `test/src/`.

A separate whole-shape bounding-box precision investigation identified reference circle extrema and cylinder constant-V isoline bounding arithmetic that differ from scaling an already evaluated document-space box. That work is not included here; no bounding-box or core unit arithmetic was changed in this batch.
