# Reference spline bounds and retained endpoints

The bounding box encloses the retained curve interval after STEP transfer
and occurrence placement. Reprojecting placed vertices or sampling an unsegmented
basis can change the bounding-box budget and every subsequent mesh coordinate.

The nonperiodic clamped spline path now follows these reference stages:

1. Retain the increasing parameter range of the transferred 3D curve in its source parameterization.
2. Place the working-unit poles, preserving reference arithmetic order.
3. Compare natural endpoints using the geometric tolerance converted to parameter units,
   clip the interval and extract the corresponding segment of the basis curve.
4. Sample each surviving knot span with curve point evaluation and bounding box expansion.
5. Enlarge by the reference `1.5` sag factor and intersect with the original pole
   hull. The outer bounding implementation retains the common box gap separately.

Periodic and nonclamped bases continue through the established support path.
The new path requires the healed reference edge tolerance rather than deriving a
tolerance from an example, vertex count, or desired mesh size.

The calculation combines the control polygon bound, rationality check, trim knot insertion, local control point selection, span polynomial construction and conversion of linear tolerance to parameter space.

Before inserting knots, the algorithm groups nearby requested parameters before counting output
storage. Actual insertion still receives the original inputs. Preserving this
distinction avoids allocating a new knot when the original curve already covers
the interval. The parameter tolerance and its double use the same multiplication
order to preserve binary64 rounding.

An extremely short segment can retain fewer poles than degree+1. The importer preserves
its degree, and local control point loading wraps its cursor through the stored pole array
for both periodic and nonperiodic curves. The bounds adaptor follows that local
evaluation rule. Stored curve poles and mesh node allocation stay governed by
the reference segmentation and meshing stages.

The endpoint correction removes a separate non-reference snap. A reference topology
trace retained parameter `1e-10`; the JavaScript projector returned that same value,
then a later helper changed it to zero using source-unit distance thresholds.
Returning the projector's result preserves the 3D interval consumed by
the curve tessellator. Other endpoint searches use the existing closest-point
fallback. No sample identity, topology fingerprint, or replacement threshold
selects the correction.

Verification before production integration:

- All 233 requested gallery models at nine browser settings: 2097 exact complete
  raw comparisons, including signed zero, positions, normals, indices and metadata.
- 54 real-worker comparisons, including 30 near-endpoint cases with multiple
  spline degrees, proper 3D instances, and unit/deflection settings.
- 84 focused repository tests, including rational knot insertion, periodic trims,
  seam and ownership behavior. The public custom runner preserves 4366 getter
  reads over 200 edges and identical output.
- 360 reference 3D endpoint oracles: 360 exact, versus 334 before the correction.
- Public unit and rigid-instance audit: 162/162 exact, versus 93 previously.
- 4800 limit probes contain 4550 successful reference bounds oracles, all exact.
  A second 4800 shifted/scaled-domain matrix contains 4215 successful reference
  oracles, all exact. Reference diagnostic failures are excluded from these claims.
- The 240-case overlap matrix improves from 156 to 189 exact complete results
  without regressions. The remaining 51 cases are still open.
- Four new regressions pass the candidate and fail the preceding implementation.

A quiet balanced benchmark used 50 rounds, 48 measured, and identical result
digests. Warm import medians were 87.80 ms before, 87.55 ms after, and 28.60 ms
for WASM. The paired before-minus-after median was -0.10 ms with 23 wins/48;
this establishes no speed improvement. These values exclude GPU rendering.
The WASM speed target remains open.

Required production `npm run test:src` and `npm test` are run against the
integrated frozen tree. Their completion is recorded separately from candidate
audits; partial suite logs do not establish a complete pass.
