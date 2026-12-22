# Natural extrusion meshing parity

Finite `GEOMETRIC_SET` extrusions now use natural curve edges, the reference extrusion interval/filter rules, and the shared constrained Delaunay and deflection-control implementation. The previous uniform grid and its pole-count vertex budget were removed.

## Geometric operations

- Linear extrusion construction transfers the basis curve and normalizes the extrusion vector. Rectangular trimmed surface construction leaves both extrusion trim factors at one. Thus trim parameters are lengths in the requested assembly output unit; they do not receive the source STEP length factor.
- Face construction creates the oriented natural wire in Umin, Vmin, Umax, Vmax order. The implementation retains the exact linear pcurves and independently samples each translated basis iso curve.
- Tangential deflection sampling selects linear, circular, or general-curve sampling from the curve adaptor. Retained edges also undergo the owning surface's two-dimensional deflection check.
- Unresolved interval count uses the basis continuity interval count. For a single spline interval it substitutes `control point count - 1`. Unresolved interval lookup applies that fallback to either parameter direction and excludes endpoints from the generated uniform interval list.
- The coupled NURBS analytical filters and shared reference replay generate and accept interior nodes. No captured UV arrays, target vertex counts, or triangle templates enter production code.
- Shape triangulation uses an absolute public deflection directly in the requested document unit. Meshing settings now preserve that value when deriving working-unit tolerances instead of performing a source-unit divide/multiply round trip. The default public unit is millimeter.

The WebAssembly output for the gallery's previously sparse standalone extrusion contains 140 boundary nodes, 59 filtered U parameters, 12 filtered V parameters, 400 accepted surface-node candidates, and a final 388-vertex / 634-triangle mesh. The JavaScript implementation reproduces the final positions, normals, and oriented triangle graph. Its previous mesh contained 136 vertices and 134 triangles and extruded the trim length using the source-unit factor.

Independent synthetic tests cover a single-span cubic basis in millimeter and inch source units; line, circle and ellipse basis adaptors; and default, inch and centimeter output units. They compare full geometric triangle connectivity and normals against `dist/comparison-loader.js`, including the absolute-deflection precision case. The fixture helpers contain only code-owned synthetic geometry.

Verification is in `geometric-set-extrusion-parity.test.mjs` and `geometric-set-extrusion-units.test.mjs`. Related baseline-unit and revolution working-unit tests also pass. This scoped result does not establish complete parity for the compare galleries.
