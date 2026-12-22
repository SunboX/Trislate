# Placed shared-edge owners

## First divergence

A repeated assembly geometry had identical reference and JavaScript B-spline UV range deltas and no accepted surface refinement nodes, but its initial frontier already differed. The first shared B-spline rail had the same eleven samples; its first interior parameter differed by about `4.85e-16`. Running the existing tangential-deflection algorithm with the first occurrence placement reproduced every reference rail parameter exactly. Local coordinates did not.

The reference importer triangulates each free shape before enumerating its occurrences (`WebAssembly bridge`, assembly root enumeration). Edge sampling and curve tessellation setup prepare the topological edge polygon once before faces consume it. Later occurrences share that retained polygon. Independently rebuilding polygons for every occurrence reproduced the first occurrence but changed later ones.

## Change

Root meshing scopes retain the shared topology associated with each semantic node. In their deterministic traversal order, the first placed owner prepares the shared edge polygons using the existing producers, its document placement, and its working placement. All occurrences of that topology receive the same map before serial sampling or asynchronous mesh-job dispatch. Worker execution order therefore cannot select a different owner.

Identity placements reuse the original polygons. Shapes with no retained shared polygons preserve the original empty map; rebuilding discovery without any shared polygon is unnecessary and changes sampling cache identity.

No refinement rule, sample quota, triangle template, geometry coordinate, or fixture identifier is added to production meshing code.

- After topology repair splits a circle, edge discretization stores one 3D polygon per replacement edge. Each incident pcurve can refine that edge’s original curve sampling node prefix. Worker jobs carry the ordered child parameter tables with their shared 3D points, and each face evaluates its stored pcurve at those parameters.

## Verification

The focused regression compares complete public positions, normals, oriented triangle incidence and unused-node retention of translated and rotated shared occurrences against reference output. It runs once in deterministic job order and once with structured-cloned jobs dispatched in reverse order. The original local-map implementation fails the first occurrence's normals and four triangles. A separate regression preserves empty-map identity, and the existing browser-worker clone test exercises an unrelated placed analytic shape.

The full assembly audit must also remain available separately: the targeted shared-geometry fix does not establish parity for unrelated faces or models. Full repository tests are coordinated by the parent integration task.
