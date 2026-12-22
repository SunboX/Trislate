# Cylinder working line ranges

Reference STEP transfer keeps 3D line parameters in working length units. The
generated pcurve and its edge samples consume those retained parameters directly.
Converting a projected parameter to document units and back before evaluating a
pcurve can change its final bit, even when the document-space XYZ is unchanged.

The source now retains the working interval through cylinder line fitting projection
and evaluates line endpoints with those original parameters. The cylinder helper
was extracted from the large loop sampler into
`reference-analytic-cylinder-edge-samples.mjs`. Existing explicit transferred ranges
retain precedence. No triangulation decisions, tolerances, or diagonals are fitted
to model output.

The reference source path is STEP line transfer / edge parameter range, followed by
projected line construction and 2D line point evaluation.
Mesh boundary repair and the range splitter consume that stored pcurve before
the Delaunay frontier is constructed.

The original-pass reference trace for the public regression retains endpoint V
`6856.000000000008`. Dividing to document inches and multiplying back produced
`6856.000000000009`. Feeding the exact reference UV input into the existing JS Watson
implementation reproduced its complete graph, locating the divergence before
triangulation. Keeping the working parameter makes the entire public model pass
strict geometry, normals, and oriented connectivity comparison.

Six code-owned partial-cylinder controls vary phase, radius, axial intervals,
independent line origin, cyclic placement, and millimeter/inch/foot output units.
All six match the unchanged reference dist output. Sixteen neighboring closed-wire,
period-shift, cylinder-metric, and output-unit controls pass. Other AP203 cylinder
residuals remain under investigation; this is not full gallery acceptance.

## Removed complementary-rail shortcut

The encountered `sampleSmallComplementCylinderOpenBandFromRails` path selected
rail sweeps using neighboring surface signatures, then prescribed connectivity
through `stitchRings`. Reference builds the healed pcurve wire and runs its ordinary
cylinder range splitter and Delaunay frontier for these long arcs too.

The shortcut and both preemptive dispatches were deleted. The general pcurve
path already reproduced every retained UV from the original reference trace, and
the JS frontier supplied with those reference inputs reproduced the reference graph.
The complete public complementary-rail regression now passes. Six additional
synthetic long-arc controls vary the two circle frames, phase, radius, height,
placement, line origin, and three output units. They failed with the shortcut
and pass through the general reference-derived path. No replacement rail-layout
template or neighboring-surface allowlist was introduced.
