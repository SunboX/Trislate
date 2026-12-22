# Reference B-spline resolution and shape-process working precision

## Reference contract and first divergence

B-spline surface parameter resolution (B-spline surface evaluation) obtains its cached inverse derivative bounds by calling surface parameter resolution with a tolerance of `1`. Each later request multiplies its tolerance by that cached inverse. Surface parameter resolution multiplies each derivative bound by its degree before multiplying it by `M_SQRT2`. Direct tolerance division and combining the final two multiplications change rounding and therefore the extended point-to-surface extrema lattice and its converged endpoint roots.

Separately, shape processing serializes topology repair precision in transferred working coordinates with six significant digits. The exact serialized scalar must survive conversion into document coordinates. Dividing the working value into document units and subsequently multiplying back is observably lossy. Meshing settings now retain `workingRepairPrecision`, and the existing topology repair projection-settings selector forwards it as `workingModelPrecision`. This preserves the existing transfer-versus-topology repair lifecycle selection.

The first observed public discrepancy was the rational B-spline support of `bull.stp`, STEP face 1565 (public face 28). The reference original meshing pass was validated against checked-in dist: all 36 original XYZ nodes and the entire oriented triangle graph agree exactly. Source/reference range bounds, axis lengths and range deltas also agree exactly. The first difference is earlier, in the generated line pcurve for edge 902:

- Reference location U: `-8.131970504578985e-17`; direction U: `-7.410275157303153e-19`.
- Previous source location U: `-8.126549493716557e-17`; direction U: `-7.237719022241113e-19`.

The corrected arithmetic with the retained reference topology repair working precision produces both coefficients and the projected endpoints exactly. Changing the tolerance alone merely compensates for the wrong arithmetic and was rejected.

## Verification

The optional reference `TraceBSplineSurfaceNewton({traceResolution:true,...})` diagnostic now returns B-spline surface parameter resolution directly. The code-owned test compares 144 reference resolution requests (288 axis comparisons) across degrees 1/2/3, rational/nonrational nets, translations, parameter-axis exchange, two geometric scales, and three tolerances. The former arithmetic fails this reference oracle. The new arithmetic passes every comparison exactly.

The public regression checks the complete Bull model at default settings, plus the affected face at a different absolute/angular deflection and with foot output. Each comparison preserves joint XYZ/normal node matching and the full oriented triangle graph, with normal distance below `1e-7`. Fresh per-face diagnostics also record unrelated preexisting whole-model custom-setting gaps on faces 5/6/19/20/31/32 and a foot-output interior-node gap on face 31; the focused regression does not claim those other surfaces are solved.

The existing global-uncertainty, projected analytic topology repair precision, B-spline closure and output-unit suites additionally passed 27 checks. No node quotas, triangle templates, fixture selection or meshing parameter thresholds were introduced.
