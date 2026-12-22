# Circular edge deflection and wire healing

The geometry kernel computes each physical edge's meshing deflection from its requested budget and the distances between the retained 3D curve range endpoints and the corresponding topological vertices. Circular tessellation now applies that calculation before generating and refining a shared polygon. When periodic shape healing splits a circular edge, each resulting edge uses its own retained range and vertices to compute its budget; neighboring owners then consume the same shared polygon.

During wire repair on a cylinder, the importer now checks adjacent straight pcurves for intersections and bounded overlaps, even if every pcurve in the wire is a line. It uses the reference cylinder U/V resolutions and shared parameterization tolerance rule, and propagates repaired edge and vertex tolerances to incident faces before meshing.

Reference-backed generated tests exercise circular edges with displaced vertices, periodic splits, opposite curve and face directions, units, placements, and shared sphere/cylinder owners. The separate general problem of overlapping wires that require multiple physical edge pieces remains open; a single shared-edge polygon cannot represent that reference healing sequence.
