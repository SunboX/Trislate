# Reference tolerance-aware mesh classifier

The first divergence on a warped NURBS frontier occurred before Delaunay insertion. The source accepted a range-node candidate through a center-only polygon test. Reference trim classification rejected it. Both implementations had the same 83 registered boundary nodes, 22 generated surface candidates, adjusted parameter range and physical Delaunay scale.

Node insertion setup registers the original oriented pcurve wires with the range splitter's UV tolerance. Boundary wire registration determines material orientation from accumulated non-opposite turns. point-in-polygon test normalizes the polygon and tolerance, checks vertices and edges, then compares horizontal-ray parity at all four corners of the query's tolerance rectangle. An uncertain result is OUT for meshing. A center-only containment test therefore accepts candidates that reference deliberately excludes.

The JavaScript classifier follows those operations and consumes the same range/tolerance context as the reference UV-node registry. The NURBS control replay supplies it for initial surface-node filtering and subsequent control candidate classification. Other sampler paths retain their existing classifier contracts.

The opt-in `TraceMeshClassifier` diagnostic accepts arbitrary wires, tolerances, parameter ranges and query points and calls the reference classifier directly. It does not alter import or meshing behavior. The diagnostic build was frozen under `/tmp/comparison-reference-oracle-mesh-classifier-20261019-084807`; pre-copy, post-copy and destination hashes match.

Verification:

- Three code-owned polygon families vary anisotropic scale, translation, orientation, a hole and near-boundary probes. All 177 query states per family match reference exactly.
- Replaying the original-pass warped frontier through the diagnostic reproduces all 22 recorded reference decisions exactly.
- The public-budget regression fails against the prior frozen source (84 nodes / 83 triangles) and passes after the port (83 nodes / 81 triangles), including complete reference geometry, normals and oriented connectivity.

Full-gallery and repository acceptance remain separate from these focused checks.
