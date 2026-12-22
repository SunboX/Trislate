# Reference face-wide B-spline frontier registration

## First divergence

The original reference meshing pass on a trimmed NURBS support retained 54 frontier nodes. JavaScript retained 55. Both implementations already had bit-exact reference range deltas and incident vertex/face tolerances; changing the deflection threshold was not justified. The extra source node was a pcurve endpoint near an earlier retained endpoint. Reference mesh vertex index merges them in normalized UV space, whereas JavaScript used exact double-string keys. The difference changed frontier repair and all subsequent control iterations.

Mesh node insertion first collects every classifier wire and measures the common range. Mesh initialization then registers every stored pcurve sample through one vertex tool per face, in curve-parameter allocation order. It preserves the first registered XYZ and UV, assigns reused node IDs to later samples, suppresses self-links and marks every registered frontier slot as used even if no triangle references it.

## Implementation

The B-spline wire sampler can now defer allocation. The shared trim mesher prepares all classifier wires, constructs one reference range/tolerance registry, and allocates each wire through that context. Classifier samples remain independent and unmodified for range splitting and interior-node generation. The default single-wire API uses the same allocator. The extracted allocation and material-orientation modules contain the existing orientation behavior; there are no node-count or model-selection rules.

Tolerance follows parameter tolerance calculation: each axis uses the maximum of the capped surface resolution times 1.1 and its adjusted parameter span times 1e-7. Surface resolution is computed from actual working poles. Cell sizes multiply by 14 before dividing by the range delta. The existing vertex inspector preserves reference nearest-match, circular/rectangular distance and tie behavior.

## Validation and remaining work

Code-owned warped B-spline faces with holes nearly touching an outer corner failed before this change by retaining an extra node and different triangle connections. They now match reference nodes, normals and oriented graphs over three corner separations, varied curvature/placement, and millimeter/inch/foot output. Unit controls cover anisotropic supports, working scales and shared-wire first-XYZ retention. Existing annular, multiwire, complex-dispatch and pcurve-healing controls pass.

The reference 54-node frontier allocation is reproduced. Its difficult self-overlapping polygon still has an independent frontier-repair divergence. A reference-input trace isolates that later difference; this change does not claim the entire NURBS comparison is solved.
