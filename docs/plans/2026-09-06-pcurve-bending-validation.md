# Validate pcurve bends before changing the classifier

Wire gap detection identifies a UV gap using twice the maximum reference U/V
resolution of the shared vertex tolerance. This is an analysis result, not an instruction to
move pcurve poles.

Wire gap repair then calls pcurve endpoint adjustment and replacement pcurve construction. The temporary edge
retains its shared parameterization flag, so edge parameter alignment validates the candidate
through edge validation. That check evaluates 23 shared parameters, retains the maximum
3D distance, and multiplies it by 1.00001. Bending is selected only when both candidates fit
the existing edge tolerances or the permitted vertex-tolerance increase. Otherwise the repair step can
increase vertex tolerance while leaving the pcurve poles unchanged.

The JS wire helper previously bent every detected gap immediately. The resulting endpoint-pole
delta also changed interior pcurve samples. One cap in the comparison retained exactly the same
17 boundary positions, 35 total vertices, and 51 triangles, but its minimum classifier U moved.
That shifted both interior seed columns and produced a maximum positional error of about
3.61e-7. The reference full-shape trace and public dist output agreed on every retained position;
the raw JS circle pcurve poles also matched reference before the erroneous bend.

The new validation helper clones candidate poles, evaluates the reference control lattice, and
applies the acceptance decision before changing sampled UVs. The fixed UV-distance cap was
removed; topological vertex identity and surface-derived tolerances control eligibility.
Transferred B-spline endpoint projection and explicit healed intervals are used when estimating
the shared vertex tolerance.

Verification covers the deliberately inaccurate interior of a synthetic pcurve, all 28 complex
mixed caps at default and finer deflection, and the direct mixed pcurve regressions. The corrected
cap now matches reference positions within 1e-9 and retains the full reference triangle graph.

The boundary-position contract was also checked after the shared deflection collector began
placing geometry-local XYZ itself. Closed and periodic analytic extrusion callers now pass
local positions. The public closed-shell regression checks six translated shells and six planar
caps, including positions, normals, and oriented triangle graphs at both deflections.
