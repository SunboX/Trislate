# Reference boundary node retention

## Reference lifecycle

Mesh initialization registers each frontier point and immediately binds its node in the node map. Later, triangle collection appends referenced interior nodes to that map; it does not remove the prebound frontier nodes. A boundary node can therefore remain in indexed triangulation without appearing in any triangle. A rejected or unreferenced interior candidate has no equivalent binding.

The generic B-spline trim controller previously compacted all unreferenced positions during precontrol and control. This removed unused boundary slots and changed live node IDs before later insertion passes. Serialization then removed any remaining unreferenced positions and could weld distinct registered boundary slots with coincident XYZ coordinates.

## Change

Reference B-spline control replay keeps its internal node allocation stable by disabling position compaction after precontrol and control insertion. Its sample publishes `retainedBoundaryVertexCount`, derived directly from the actual registered wire node prefix.

Keeping the node registry also requires preserving reference retry behavior. The triangulator retries the registered ID even when that ID already exists. Candidate collection therefore excludes live triangle nodes and registered frontier bindings, while leaving inactive free controls eligible for retry. Insertion reuses the canonical registered ID instead of appending a duplicate coordinate. This keeps later insertion and triangle allocations stable without publishing failed interior nodes.

The serializer retains that boundary prefix independently of triangle references and preserves each registered slot's identity. It still removes every unreferenced interior candidate. Normal generation uses the retained graph, including the reference reader's oriented fallback normal for an isolated node. The metadata is an ordinary cloneable integer, so worker serialization follows the same binding lifecycle.

This does not prescribe output node counts, add unused duplicates, or retain failed control candidates. Earlier UV registration and projection determine the number of distinct frontier nodes and remain separate responsibilities.

## Verification

The reference public BAPL reference retains eighteen inactive rail nodes on the affected face. A focused default-import regression checks that every reference unused boundary position and isolated normal survives a structured-cloned mesh job. Before the change it fails on the first reference unused position.

A synthetic serializer regression separately checks a distinct boundary slot coincident in XYZ, an unused interior candidate, triangle index remapping, and reversed isolated-node normals. Three synthetic retry cases check existing free-node IDs, successful graph insertion, and input graph preservation. SOT default/custom winding and graph controls exercise retries over multiple reference deflection passes. Existing curved and flat multiwire B-spline controls cover holes, placement, reversal, custom meshing settings, and worker clones. Full gallery and repository acceptance remain coordinated by the integration task.
