# Spherical seam and shared vertex parity

A periodic spherical trim can cause missing seam repair to split a shared circular edge and build a meridian to a pole. The resulting split point belongs to both replacement edges and to every adjacent face. Importing the same topology in different placements and units must retain the reference positions, normals, and triangle connectivity.

The curve-on-surface evaluator builds the meridian's circle using the sphere’s constant-U meridian at zero longitude and applies the pcurve-origin rotations to its orthonormal frame. Those frame normalizations and rotations are observable in the approximated B-spline poles and the subsequent tangential-deflection walk. The JavaScript replay preserves that operation order.

During discretization, the mesher stores each replacement edge's topological endpoint instead of evaluating it as an interior point of the original circle. Generated split vertices therefore retain their transferred working position when their edge chains are merged. Reconstructing the 3D edge curve gives the generated seam an edge tolerance of at least `1e-5` working units. The vertex tolerance check propagates that tolerance to its endpoint. Every incident face must include the shared vertex in its maximum face tolerance, including when unit conversion makes this tolerance larger than the requested mesh deflection.

The edge override carries the split-vertex indices together with its working coordinates so that structured-cloned mesh jobs restore the same vertex provenance in a worker.

When wire splitting replaces a circular edge, the range transfer converts the split parameters through fractions of the original range. If the copied three-dimensional range moves by a period, range alignment also converts the stored pcurve. The resulting endpoints govern tessellation, while the original intersection still identifies the shared topological vertex. The spherical replay retains both values so that unit conversion and placement do not change the emitted circular polygon.

For a reversed spherical trim, natural boundary insertion can add and shift a complete outer boundary. The face stores the upper-U meridian pcurve first. After both seam occurrences move in UV space, the importer reconstructs the three-dimensional meridian from that first pcurve. The pole vertices come directly from the surface, rather than from the approximated curve. Retaining these distinct operations preserves reference rounding for rotated spheres and converted units.

Regression coverage compares the complete JavaScript and reference results for spherical and cylindrical faces sharing circular edges, including rotated placements, subdivided arcs, and multiple output units. The implementation derives the cut and its owners from the transferred topology and reference pcurves; it does not select behavior by model identity.
