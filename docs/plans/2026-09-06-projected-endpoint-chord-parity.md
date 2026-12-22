# Projected endpoint chord parity

The line projector tests a projected UV chord before interpolating a pcurve. The test applies to both direct and complex STEP B-spline surfaces, including partial isoparametric trims. It uses topology-repair projection precision, independently of meshing deflection. C1 surfaces measure distance to the surface normal line; C0 or singular surfaces compare squared separation from the source curve.

The previous complex B-spline selector required a full surface-boundary span and compared deviation against 30% of meshing deflection. This excluded valid reference endpoint chords and replaced their raw projection endpoints with an interpolated cubic. On a nearly cocircular boundary quad, an one-ULP difference changed the Delaunay diagonal and subsequent deflection midpoint insertion.

The implementation now shares the reference geometric chord check across B-spline representations. The linear-extrusion pcurve builder also runs the same check before cubic interpolation. This preserves reference straight pcurves when the source curve differs from the surface chord only within the reference projection test.

Evidence and regression coverage:

- The annular shell in the existing SMD-1004S fixture previously retained 1173 vertices / 2157 triangles instead of reference 1171 / 2153. Replacing only boundary UVs with reference UVs reproduced the exact reference mesh, proving the divergence occurred before refinement. Correct pcurve selection now matches the complete public reference triangle graph and retained positions without injected reference UVs.
- Reference isolated output face 18 in the existing 0805 fixture stores the extrusion donor rail as a two-pole degree-one pcurve. The JS builder previously returned a cubic; the existing degree-one regression now passes.
- The focused mixed-cap regression continues comparing all 12 caps at two deflections against the checked-in dist WASM.

Diagnostic reference traces were compared with the checked-in dist output; the regression oracle remains dist. No source model identifiers, coordinate tables, point-count targets, or triangle templates were added to production code.

## Transferred chord intervals

Edge construction from a 3D curve projects topological vertices with
point-to-curve projection, normalizes the resulting interval with 3D edge parameter adjustment, and
stores it on the edge. The line projector constructs its
straight B-spline with those source parameters. The endpoint chord evaluator must therefore
use the same transfer projector as the edge tessellator whenever the retained interval has
not already been recorded on the descriptor. A separate closest-point solve can retain the
correct endpoint UV poles while shifting the knot interval and every interpolated UV.

The original meshing-pass diagnostic for the public AP203 filler sample matches checked-in
dist positions exactly and has the same triangle graph. It showed the first source divergence
on a straight degree-one pcurve: its final knot differed by approximately `2.4e-9`, although
both endpoint poles already matched reference. Reusing the transfer parameter resolver removes
the propagated interior-position drift. Public dist regressions cover the complete filler
mesh at default and changed angular deflection, plus the structurally different bull sample.
The comparison keeps the existing `1e-9` position and `1e-6` normal tolerances.

Requested output units also determine the transfer working unit. For a STEP context without
`GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT`, representation unit selection uses the numeric
default read precision (`1e-3`) directly in that working unit. It scales an explicitly
declared uncertainty by the source-to-working conversion instead. Treating the missing-value
default as millimetres rejected valid endpoint chords for inch output. Precision construction
now distinguishes these cases, including the root tolerance context.

Conversion-based units can produce a source-to-working factor one ULP from one. The reference importer still
multiplies every control pole by that factor before projection. The projected-geometry path
therefore skips conversion only for an exactly unit factor. On the inch public regression,
this retains the reference line's zero U slope; the adjusted range ends one ULP below the final
surface knot, and reference's exact interval membership selects the same surface seed lattice.

## Automatic face precision correction

Small working-coordinate models also exercise face repair's automatic precision
correction. The minimum edge size calculation samples each edge's retained 3D curve at its first,
last and midpoint parameters and takes the smallest resulting axis-aligned box diagonal.
When `min(initial precision, minimum edge size / 2) * 1.00001` lies above linear tolerance and
below the saved precision, topology repair temporarily applies it while repairing that face's wires.
This calculation uses the same precision limits and three-point bounding boxes as the reference importer.

Each owner in a connected B-spline component receives its own corrected precision before its
pcurves are retained. Applying the correction only when the final face is sampled is too late:
an earlier neighboring owner may already have prepared the component's stored pcurves. The
saved base precision is carried separately, so a small first face cannot lower a later face's
precision. Owner tolerance estimation uses the same correction; otherwise a falsely accepted
straight chord can inflate face deflection and suppress its surface seed lattice.

The public filler regression now compares complete retained positions, normals and triangle
graphs in millimetres, centimetres, inches, feet and metres, plus changed angular and absolute
deflection settings. Missing versus declared uncertainty is also exercised through a generated
STEP import and generic face-precision cases. The immutable original-pass foot trace matches
dist positions exactly and has the same graph; its corrected projection tolerance is
`0.00077465748398910248`, which rejects a source chord that the uncorrected `0.001` accepts.


## Wire period placement precedes owner tolerance validation

Generated cylinder pcurves participate in the face's forward working wire before
the approximation error check evaluates the stored representation at its 23 weighted
parameters. Measuring an independently regenerated, period-equivalent pcurve is insufficient:
reference trigonometric evaluation of the shifted coefficients can differ by an ULP, changing the
shared edge tolerance and the whole shape's relative mesh budget.

The cylinder owner context now builds pcurves in working coordinates, applies the existing
seam-copy and periodic wire shift correction replay in forward wire order, and shares those immutable
representations between owner measurements. The cache includes working scale, transfer precision,
face precision and face identity. Source parameters and tessellation budgets do not select a
periodic branch.

The regression was traced from a 4e-16 edge-tolerance difference to a global deflection difference,
an ULP in a retained curve sample parameter, and finally different B-spline refinement graphs.
Using the shifted reference coefficients restores the edge tolerance and shape deflection exactly.
Three code-owned cylindrical wires vary phase across the periodic seam, scale, rotation and radial
B-spline deviation. Both default and inch output compare all retained projected poles and owner
tolerances exactly with the original reference pass. Complete public importer regressions retain
metadata, unused node slots, normals, oriented connectivity, and the worker structured-clone path.
