# Toroidal trim replay without captured mesh budgets

The mixed torus trim sampler now derives its complete mesh from retained edge samples and reference
range splitting. It no longer selects a 22-point boundary and 35–37 interior nodes from exact radius
and spline signatures, redistributes samples to reach those totals, constructs a prescribed frontier
triangle graph, or retries rejected candidates until a requested total is filled.

The implementation follows these reference operations:

- Toroidal surface node generation filters the boundary parameter maps and emits
  candidates in U-major order. Spindle tori use the computed uniform U step because their boundary
  points do not provide a representative U map.
- Delaunay node insertion classifies candidates and submits one batch
  to Delaunay vertex insertion. The shared constrained replay decides which candidates survive.
- Shape traversal visits faces with forward orientation. The outer classifier polygon
  therefore has positive UV orientation, independently of its orientation inside a shell.
- Triangle collection and node export retain only triangle-referenced nodes
  and assign their output indices at first use. Rejected interior candidates do not become output
  vertices.

Topology selects the mixed circle/B-spline route; radii, spline degree, and pole counts do not select
an output budget. Boundary tessellation uses the ordinary meshing settings without extra tightening.
The existing exported frontier diagnostic helpers remain available, but this production path does
not call their prescribed triangle construction.

Structural tests cover changed radii and spline degree, boundary sizes on either side of the former
quota, reference parameter-product ordering, proportional geometry/deflection scaling at the range-node
phase, removal of unreferenced candidates for a synthetic skew trim, and reversed source wires.
The AP203 torus B-spline-side regression also passes with 33 vertices, 43 triangles, and its reference
integrated area after normalizing classifier winding.

Reference trace comparison of the four existing `0805.step` torus faces reproduced all triangle graphs
with no output quotas: STEP faces 5047, 6116, 7796, and 9227 produced 59/94, 58/92, 57/90, and 57/90
vertices/triangles respectively. Each mapped triangle-set difference was zero; maximum coordinate
differences were at most 4.04e-13. This is face-level geometry evidence, not a claim of completed
whole-gallery or bit-exact floating-point parity.
