# Reference planar line support bounds

A planar face takes its bounds from its edge geometry. For a straight edge, evaluate the 3D line at both retained parameters. The shared topological endpoints make no separate contribution to the face box.

A shared vertex can be slightly off its supporting line. Projecting it onto the reference normalized unit direction therefore produces a geometric endpoint that differs from the vertex, even while both remain within the edge tolerance. Bounds must also use the arc-length parameter of the transferred 3D line, rather than the parameter of the original STEP vector with its independent magnitude. Replacing the geometric endpoints with vertices can change the free-shape deflection and, subsequently, a cylinder's Delaunay diagonal.

The shared `resolveStepLineEdgeEndpoints` helper now resolves retained ranges, or projects endpoints with `resolveTransferredLineDirection` when no retained range exists. It evaluates in working units. A placed adaptor transforms the line origin and direction before evaluating the retained interval. Raw and placed planar bound accumulation consume the same geometric endpoints. This changes bounds only; the mesh's topological vertices remain authoritative for endpoint ownership.

The bounding process has four steps.

- Recover the retained interval of each 3D line.
- Apply the placement to the origin and unit direction.
- Evaluate the placed line at both ends of that interval.
- Accumulate the bounds of each planar face.

Regression coverage compares the reference planar support extremum that first changed the shared-shape budget, the complete affected public mesh through serial and structured-cloned workers, and synthetic planar wires with varied vector magnitudes, parameter offsets, rotations and length units. The complete ESP comparison also passes all 41 meshes, including retained nodes, normals, oriented connectivity, labels and hierarchy.
