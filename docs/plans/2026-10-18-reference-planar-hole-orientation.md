# Reference planar hole orientation and allocation

The code-owned secant circle/rectangle regression retained the same 44 positions and normals in both importers, but JavaScript emitted 43 triangles with one unused node while reference emitted 42 triangles with two unused nodes. Matching the point set was insufficient.

Wire orientation correction reverses a hole's ordered wire data before meshing. Wire registration then applies wire ordering to that corrected wire, and mesh initialization allocates each resulting pcurve in curve-parameter order. The JavaScript multiwire path had supplied the original positive-area hole to its single-wire sampler and only considered material orientation during later allocation. That preserved an incorrect edge allocation sequence at the secant intersections.

The multiwire sampler now reconstructs a wire with its corrected sense before pcurve ordering and endpoint healing. The outer wire has positive reference sampled area and hole wires negative area. No node counts, triangle patterns or fixture identifiers select this behavior.

Replaying only this reference wire reversal in the diagnostic prototype produced the exact 44-node, 42-triangle graph and both retained unused nodes. The public regression now passes its original tangent/secant cases plus two newly added rotated secant variants; converted units, offsets and both shared-owner public controls pass as well. Broader planar integration checks remain separate.
