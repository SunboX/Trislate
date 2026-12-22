# Planar analytic wire intersections

The reference importer repairs intersections between face wires before meshing. Face repair calls intersecting wire repair; that algorithm intersects projected pcurves, splits both interior curves at a shared vertex, or reuses an existing endpoint when only one curve is intersected internally. The topology replacement map propagates every edge replacement to its other face owners.

The JavaScript topology now performs the analytic line/circle point-intersection part of this repair. It uses the existing exact planar pcurve projection, moved into BREP so geometry transfer does not depend on meshing. Circle point projection was extracted similarly, with compatibility exports preserving existing consumers. The new intersection helper follows line-circle intersection, including the `1e-10` intersection tolerance, signed axis angle and periodic domain adjustment. Splits follow the reference 30-modification bound and occurrence order. Existing planar wire orientation runs after repairs.

A geometric intersection parameter is not necessarily the final 3D edge parameter. Projected edge range transfer evaluates the pcurve on its support and projects that point onto the 3D curve. Its linear-parameter distance acceptance decides whether to retain the initial parameter. Preserving this arithmetic resolved the final circular boundary and Delaunay differences without selecting any output graph or count.

Verification uses the checked-in `dist` WASM as the rendered-output oracle. Both connector fixtures match all 96 public face summaries, hierarchy, vertex and triangle totals, and oriented triangle coordinate keys at the gallery precision. Focused regressions compare all six repaired faces at default and changed meshing budgets, including positions, normals and complete connectivity. Generated cases vary translation, length units, circle radius, rotation, and tangent versus secant intersections.

The initial implementation covered line/circle point intersections. A separate endpoint-crossing allocation difference in planar orientation was under investigation at the time.

## Circular trims and face orientation

Intersecting wire repair intersects both projected circles with conic intersection. The radial tolerance band on the first circle can produce separated crossings, tangency intervals, or complete coincidence. Each interval is clipped against the first trim, projected onto the second circle, clipped there, and projected back. The original orientation of each circle determines its reported parameters and transitions. A split at the periodic seam can leave two distinct overlap intervals. The repair step resolves an overlap only when its intersector reports exactly one segment.

When wire orientation correction probes another wire's circular edge, UV face classifier first classifies its polygon. An ambiguous result invokes face classifier. For each admissible ray the planar circle intersector checks the ray origin against its bounded 2D point-to-curve distance extrema records. It then intersects the bounded line and stored pcurve using separate geometric and endpoint tolerances. This second operation can classify the ray head as on the boundary. At the closing vertex, face traversal can exhaust its candidate rays and preserve the reference no-wire state.

The circle-domain regression records direct reference crossing and tangency transitions, reversed coincident trims, the predecessor of a full turn, and a negative-zero line parameter. Public tests compare complete shipping-WASM results across disk and chord boundaries, separate closing seams, reversed support orientation, changed units, and cloned mesh jobs.
