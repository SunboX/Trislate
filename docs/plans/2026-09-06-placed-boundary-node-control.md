# Retained boundary nodes and occurrence placement

Reference node registration stores the provided 3D edge point. Triangle data lookup reads that stored point from the node map; it does not replace the node with a surface evaluation or discard it according to a face-deflection distance test.

The JavaScript control collector receives geometry-local surface and boundary data and applies the occurrence placement once to both. An older direct B-spline helper and analytic-band fallback placed the boundary points before passing them to this shared collector. This applied placement twice to the mesh nodes while surface candidates were placed once, producing false deflection and many interior insertions on assembly occurrences.

Both callers now retain local curve points. The direct helper also no longer discards a retained node when its pcurve evaluation is farther away than the face deflection. Shape healing can legitimately preserve such a difference, and the reference control algorithm measures it against the retained mesh point.

The focused regression compares a placed ruled B-spline face with the checked-in reference importer at the same absolute deflection. Before correction it produced 88 triangles while reference produced 18; the corrected path preserves the reference boundary-only geometry. A separate structural regression ensures a translated/rotated occurrence does not alter the local point carrier.

The wider comparison galleries still require ongoing verification. This correction addresses the boundary-node placement contract; it does not establish gallery-wide rendering parity.
