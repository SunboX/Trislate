# Blank-render reference comparison

The October audit checked 39 blank renders from the [archived STEP inputs](evidence/README.md#archived-recovery-inputs)
against the bundled WASM importer with caching disabled. Both engines used the comparison workers,
default parameters, gallery camera, and the same WebGL viewer. Pixel readback
confirmed four reference-visible cases and 35 cases with no visible reference render.

| Model | SRC before | SRC after | Reference vertices / triangles |
| --- | --- | --- | --- |
| Gs051.stp | Blank | Rendered, exact reference mesh | 165 / 181 |
| Gs131.stp | Blank | Rendered, exact reference mesh | 3,120 / 6,004 |
| Tfa230.stp | Blank | Rendered, exact reference mesh | 199 / 267 |
| Tfa235.stp | Blank | Rendered, exact reference mesh | 1,121 / 2,034 |

The other 35 cases comprise 19 reference imports with no triangles and 16 reference
meshes that also produce a blank view. These are not counted as successful
visible renders or as proven SRC geometry defects. In particular, extremely
thin, small, and distant geometry can be present without visible pixels.

## General fixes and first divergences

- Straight edges were excluded from the sphere/torus stored-pcurve pipelines.
  Reuse pcurve construction's projection, periodic placement, interpolation, and
  curve-on-surface deflection splitting for transferred physical line ranges.
  Source XYZ vertices remain independent of their supported UV positions.
- Replay STEP line construction's VECTOR magnitude test in working length units:
  its squared magnitude must not be below `linear tolerance * linear tolerance`. A zero vector
  is not a unit vector. STEP edge loop transfer skips failed edges closed on the same
  vertex and fails other untransferable edges; STEP face transfer retains its support.
  face repair removes empty wires and rebuilds natural bounds on finite
  spheres, tori, and rectangular B-spline/extrusion supports.
- Reference drops closed zero-interval physical lines and heals collapsed standalone
  lines between distinct vertices. A nontrivial stored pcurve between independent
  vertices must survive for reference curve reconstruction, even when XYZ endpoints
  coincide. Unsupported reconstruction continues through the existing sampler.
- Reuse the reference spatial wire ordering walk before missing pcurves are generated
  for disconnected edge occurrences. This controls projection-cache order and
  the periodic representatives of repeated seam occurrences.
- Replay UV sample validation: exact coincident UV controls are removed
  before interpolation, retaining the final source parameter. Smallest positive normal double
  is `DBL_MIN`, not a fitted geometric epsilon. Two retained controls produce a
  degree-one B-spline; three produce a quadratic.
- Validate the retained line pcurve with edge validation's 22 control spans
  and `1.00001` enlargement. Bounds and face deflection consume that representation.
- Artificial spherical meridians apply mesh deflection's curve-endpoint to
  topological-vertex deviation before tessellation and 2D refinement. Reapplying
  the occurrence budget afterward incorrectly loses this endpoint deflection.
- Line replay requires a regular toroidal parameter chart. Horn/spindle supports
  and lines crossing the rotation axis retain the existing sampler until their
  singular branch/iso-curve replacement is supported. Treating these as regular
  charts can collapse valid geometry or stall triangulation.
- Toroidal frontier nodes use reference UV cell registration. Shared XYZ vertex
  identities do not merge the distinct UV endpoints of a periodic seam. Circular
  polygons preserve both endpoints of their full parameter interval.
- Physical line parameters and pcurve knots retain working-unit arithmetic
  through unit conversion. Scaling and refitting a polynomial cache changes UVs
  by ULPs, which can change Delaunay connectivity and accumulated normals.

No production conditions depend on model names, labels, coordinate tables,
topology fingerprints, or desired output counts.

## Verification

The archived line-trim tests (`aa341edd92a0:test/src/compat/analytic-line-trim-reference-parity.test.mjs`) record the original comparison cases.

The reference comparison checks joint position/normal attributes, oriented triangle
connectivity and order, metadata, and unused-node retention. All four original
cases match exactly. Regression cases also compare alternative deflections,
inch output, cyclic coordinate permutation, and translated placements. Code-owned
torus fixtures exercise zero and sub-tolerance vectors at independent radii and
placements, in millimetre and inch output.

The final browser rerun attempted all 39 files in both engines: eight visible
renders (the same four in each engine), no non-finite output, no worker timeout,
and no browser exceptions. SRC reports three empty imports and 32 blank views;
reference reports 19 empty imports and 16 blank views.

Local artifacts under `output/playwright/blank-render-audit-20261030/` include
the paired browser results, imported meshes, reference traces, and visual report.
`tools/inspect-reference-step-trace.mjs` now exposes existing reference diagnostics with
`--projection-points='[[x,y,z]]'` and `--trace-healing`. Use `--compact` or disable
large replay histories when only transfer diagnostics are needed.

`npm test` passed: 4,310 passing tests, zero failures, 11 skips, and five TODOs.
The final focused suite passed eight tests, including singular/axis-crossing
projection, failed closed-edge occurrences, and natural spherical/spline bounds.
The complete uncached 2,590-file gallery rerun reported 1,247 rendered, 1,247
empty, 34 blank views, and 62 failed imports. It reported no non-finite geometry,
invalid indices, timeouts, or browser exceptions. Visible pixels do not prove
reference parity outside the 39-case comparison.
The final `npm run test:src` rerun passed: 4,286 passing tests, zero
failures, 11 skips, and five TODOs.

Changed non-visible gallery results were also checked in 42 fresh reference workers.
None produced reference triangles; one additional case outside the 39-case audit
trapped in reference WASM. This does not establish reference parity for all gallery
models, nor count an importer failure as a successful render.

The local package version is 0.0.51. Nothing was published.
