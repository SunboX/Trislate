# Reference circular pcurves on B-spline boundaries

The structured B-spline boundary sampler now reconstructs circular pcurves using the reference source-parameter interval and the reference boundary-isocurve projection. This replaces a two-dimensional closest-point projection of the interpolation lattice. Although the old boundary UV errors were only about `5e-15`, they changed Delaunay insertion and subsequent deflection control.

The projection step first identifies boundary isocurves. For a B-spline isocurve whose parameterization differs from the circular source, it projects each interior source sample using the last accepted isocurve parameter as the initial guess. The JavaScript sampler now uses the existing reference-compatible one-dimensional continuation projector for this path. It retains the endpoint parameters and evaluates the interpolated pcurve at the actual retained circular sample parameters.

Circular sampling also uses the curve tessellator's deflection limits at every arc length. The previous structured-cap path called a baseline count function that assigned seven segments to a broad range of short arcs. Reusing the reference curve-level count removes that fixed density, allowing coarse and fine settings to produce the reference boundary nodes.

## Geometric operations

- Surface projection determines the number of control samples, generates curve points, detects isocurves, and approximates pcurves for nonanalytic isocurves.
- Curve analysis: seeded curve projection continuation along the selected isocurve.
- Curve tessellator: precise linear and angular curve limits.
- Tangential deflection sampling: circular arc sampling parameter increments and final endpoint.

The local diagnostic reference build showed all 25 interpolated pcurve poles matching numerically for each of three circular boundaries. The focused precision regression retains representative reference poles and sampled UV values without rounding; signed zero is normalized only in assertions because reference JSON cannot retain its sign.

The public regression compared against checked-in `dist/comparison-loader.js`, independently of the diagnostic build. Both cap faces in `C3.0A.step` and `C3.5A.step` have matching retained positions within `1e-9` and matching oriented triangle graphs for default settings, coarse absolute deflection `0.03` with angle `0.75`, fine absolute deflection `0.01` with angle `0.25`, and a translated STEP payload. These checks cover 16 face comparisons. Mesh node counts arise from the reference refinement process; there is no model-specific node budget or coordinate rule in the new projection path.

The original precision test (`79b3499ecd01:test/src/mesh/structured-circle-pcurve-precision.test.mjs`) and full cap comparison (`79b3499ecd01:test/src/compat/structured-cap-reference-control-parity.test.mjs`) used the retired parts. For new comparisons, see [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests).

This result covers the circularly trimmed B-spline cap path. Gallery-wide reference parity and the consolidated suite are tracked separately while other sampler families are being rewritten.
