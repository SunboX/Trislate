# Reusing repaired wires on periodic cylinders

When a cylindrical face supplies a shared edge to another face, the shell splitter needs the curve as it appeared on the supplying face at the end of seam repair. The active interval and the coefficients of its 2D curve (pcurve) already reflect wire orientation, whole-period shifts and earlier edge replacements.

[The cylinder splitter](../../src/mesh/sampler/cylinder/periodic-spline-cuts.mjs) can read these occurrences directly during a private face visit. It accepts elliptical sections, circles represented by straight isoparametric lines and B-spline rails with a complete transfer. Every occurrence must identify its source edge unambiguously, retain both interval limits and supply its pcurve in working units.

An incomplete wire, an unsupported curve, a supplied pcurve or an active projection observer requires a full transfer. Each geometry scope owns its face relationships and in-progress records. A cloned or mutable job prepares its own wire.

## Projection between adjacent ellipse pieces

Before fitting a pcurve, the projector saves the two endpoint UVs with their 3D positions in working units. The next physical curve checks both entries at each of its four chord probes. Two pieces of a closed ellipse can share both positions even when their closing parameters differ by a full turn. The chosen period then affects every interpolated U coefficient.

[The ellipse projector](../../src/mesh/sampler/cylinder/periodic-ellipse-chains.mjs) passes this ordered pair between successive pieces. The order changes only when the 3D distance falls strictly below the linear tolerance. Equality preserves the original order.

## Verification and measurements

[Wire transfer tests](../../test/src/mesh/reference-periodic-donor-wires.test.mjs) check that reuse returns the repaired occurrences and that their curves, intervals and order agree with an independent transfer. Diagnostics from the first pass provide the knot multiplicities, weights, axial coordinates and analytic lines at the cutting grid. Forward and reversed face orders cover both a copied ellipse and an unsplit section. The tests compare the spline poles and knots before and after splitting in millimetres, inches and feet.

In a warmed Chromium worker, the STEP Tools `nasty_cheese.stp` import avoided a second transfer on 464 of 509 eligible cylinder visits covering 2,850 edge occurrences. Across 12 balanced trials the median paired saving was 100.65 ms compared with [reusing only cut parameters](periodic-donor-cut-parameters.md). All 117 complete target and control outputs matched the shipping reader in field order and binary64 values.
