# Reference spherical support bounds

The unplaced face-box resolver previously handled complete spheres and the two-meridian complement, then fell back to three-dimensional trim-edge boxes for other spherical faces. That fallback changes the bounding-box-ratio meshing budget: a restricted spherical support rectangle can include extrema outside the visible arcs.

The reference path is shape bounding box expansion → restricted face surface adaptor → UV bounding box expansion → surface bounding box expansion → sphere bounds calculation. Planar B-spline bounds calculation includes the complete stored pcurve pole hull, after periodic wire shift correction translates its coefficients. Spherical V is nonperiodic, so UV bounding box expansion clips a pole hull only when it straddles a natural V boundary. The support box includes the rectangle's isocurve boundaries and Cartesian extrema; it is not the box of the three-dimensional trim.

The new spherical bounds helper consumes the existing generated circular pcurve evaluator and its retained coefficients. It follows the same source intervals, endpoint cache and wire period repair used by meshing. An unsupported curve or an open parametric wire delegates to the existing fallback rather than inventing missing seam edges. A negative isolated wire without a seam or degenerate pole triggers the reference natural boundary requirement test contract: outer boundary test uses signed wire area, and natural boundary insertion adds the sphere's natural outer wire. This produces a complete support box. No edge-count selector or fitted extent is used.

Both unplaced shape bounds and separately placed spherical support bounds use this stored UV rectangle. Placement precedes the Cartesian extrema calculation.

`reference-spherical-stored-wire-bounds.test.mjs` validates three code-owned circular trims, including a split arc, reversed face orientation, different support axes, cyclic coordinate permutations, translations, separate occurrence placement and inch output. Before trusting the bounded original-pass trace, every selected reference position and triangle index must equal the dist output literally. Raw box coordinates and the average size retain a `2e-11` bound tolerance. The original failing state had no spherical support box; the corrected first synthetic budget equals the reference average and linear deflection exactly.

This change addresses support bounds. The separate circular spherical public graph/healing guards retain their full position, normal and connectivity assertions; any remaining producer discrepancy is not hidden by these bounds tests.

## Meridian splits and pole edges

A spherical lune can exclude a Cartesian extremum even when its retained longitude
span exceeds half a turn. For a sphere of radius 2 whose excluded interval runs
from −0.35 to +0.35 radians, the reference upper X bound is 1.8787454256947591.
Both unplaced and occurrence bounds now use the restricted pcurve range for
this trim, including when either meridian is split at the equator.

Degenerate edge repair inserts a 2D line across each pole gap with
the length of its UV chord as the last parameter. UV bounding box expansion
evaluates the stored line at that parameter. At the north pole in this
example its endpoint is 0.34999999999999964 radians, several ULPs beyond
the lower longitude supplied by the curved-edge pole hull. The bounds calculation
visits these lines in wire order and retains the first signed zero at equal extrema,
following 2D bounding box update.

The spherical meshing paths pass their committed node indices and registered
boundary lengths through serialization. Distinct seam and pole nodes can share
an XYZ position, and a registered boundary node can survive unused. The regression
compares the original reference UV bounds, Cartesian box, ordered triangulation
nodes and indices, and the complete public result across meridian splits,
rotations and face orientations.
