# Planar material-wire orientation

The planar mixed-curve caller passed its stored boundary orientation directly to the triangulator's
frontier adjustment. Reversed outer UV wires therefore selected the exterior side during that
adjustment. The result could still contain the expected n-2 triangles while overlapping outside
the intended face and reversing its accumulated winding.

Reference shape traversal meshes forward-oriented faces. The reference classifier for an
outer planar wire has positive UV area; the final face orientation is applied separately when
exporting triangles. The JavaScript caller now establishes that material-side wire orientation
and uses the shared Delaunay replay with the initial `(1,1)` insertion ordering.
Boundary coordinates and deflection-driven point counts remain the sampler's responsibility.

The live reference trace of the affected Teampart face has outer area 530.0926378889537; the previous
caller supplied the negative of that area and exported overlapping triangles totaling 644.0338.
The same cause affected 20 Unterlaf planar faces. A checked-in-dist regression now matches all 21
oriented triangle-coordinate multisets, independent of allocation order, at 1e-8 model-unit
resolution. Fresh whole-file workers have zero gallery geometry, boundary and span mismatches for
Teampart (168 faces), Unterlaf (392 faces), Nasty Cheese (331 faces), and Weldment (1999 faces), with matching counts
and hierarchy. Existing planar count/boundary tests also pass; the unrelated compact-cone exact
index assertion in the sibling planar/cone suite remains assigned to the cone rewrite.
