# Toroidal meridian frontier replay

The separate-meridian torus sampler now follows the transferred pcurves, topology repair,
edge discretization and constrained Delaunay stages. The previous column lattice, fixed
cell diagonals, count-dependent row substitutions and proportional row allocation have
been removed.

## Reference contracts

- Missing seam repair selects a common wire endpoint when possible, otherwise
  the endpoint nearest the original periodic origin. An interior cut splits the actual
  circular edge interval; it does not prescribe an output vertex count.
  Wire validation first reverses the second wire when both periodic traversals have the
  same direction; endpoint selection follows that repaired traversal.
- Edge range copy transfers split meridian intervals through
  edge parameter transfer, then places them on the periodic curve.
  curve range alignment translates each retained line representation separately.
  Every neighboring owner, including a planar cap, consumes these physical edge
  replacements. Physical chains retain independent endpoint parameters even when
  their shared vertex differs by an ULP between representations.
- Wire assignment to surface patches applies periodic wire shift correction on the original
  support before reassigning pcurves to the rectangular trimmed support. Each support's
  period is computed from its stored bounds. Successive coefficient translations are
  retained because combining them loses floating-point information.
- Isoparametric 3D curve reconstruction converts the retained original support isoline through
  Quasi-angular parameterization and tests 24 corresponding parameters against the working
  tolerance. The C1 approximation remains the fallback. 3D curve reconstruction consumes
  the forward stored original support representation of the inserted shared edge.
  Its working-coordinate poles are authoritative: dividing into document units and
  multiplying back changes the curve sampling refinement. Retained working curves carry their
  scale so they cannot be reused under a different unit context.
- Pcurve deflection refinement checks both retained pcurves after
  the shared 3D tessellation. It caches the original node count before visiting either
  occurrence and reads that prefix of the evolving discretization for the next one.
- Base triangulation registers both pcurve occurrences of that physical seam before
  the next geometric edge. Mesh boundary repair resolves shared endpoint representatives
  before allocation; coincident XYZ positions at different periodic UVs remain distinct.
  The shared circular polygon already includes its final parameter. Repeating that endpoint
  changes the healer's representative, even when the repeated point is later merged.
  Frontier registration selects the nearest registered UV within the
  isotropic linear tolerance used by the initial vertex proximity test. The range
  splitter installs its surface-scaled tolerances only after this allocation.
- Parameter range update caps overfull periodic spans to
  `first + period` before computing its three-isoline metric. The same range is used by
  toroidal parameter subdivision for the surface candidates and Delaunay insertion.
- UV bounding box expansion delegates B-spline pcurves to
  planar B-spline bounds calculation, which bounds the retained control poles. Bounding
  independently projected 3D points changes the free-shape deflection, and therefore
  later edge parameters and Delaunay ties, even when counts and positions appear equal.
- Placed torus support axes follow unit direction transformation: matrix multiplication followed by
  3D norm, the square root of the ordered squared-component sum. `Math.hypot`
  can choose a different final ULP and consequently a different shape budget. Geometric bounds's
  octant support multiplier is its literal `0.70710678118654746`.
- Stored torus wire replay preserves the Delaunay triangle node winding. Reference
  face triangle export (`WebAssembly bridge`) reverses only
  a reversed face, without consulting each triangle's XYZ cross product. A shared trim's
  curve polygon can depart from the analytic torus, so locally reorienting triangles
  against analytic normals changes otherwise exact reference connectivity and accumulated
  triangulation normals.

## Verification

The repository gallery auditor compares the entire default `chair.stp` public result
against the checked-in `dist/comparison-loader.js` reference: hierarchy, metadata, every
position and normal, complete oriented connectivity, and all retained nodes pass across
36 meshes. The same complete comparison passes with bounding-box deflection `0.0015`
and angular deflection `0.6`.

`test/src/mesh/toroidal-meridian-reference-connectivity.test.mjs` guards all twelve torus
meshes in that model using the strict mesh comparator. Existing meridian regressions
exercise the split edge chain, seven repeated public occurrences, different scales,
rotated frames, reversed surface references and reversed wire traversal.
`toroidal-shared-meridian-cap-reference-parity.test.mjs` compares complete public results
for three code-owned geometries in millimeters and inches, with different seam phases,
scales, frames and face senses. All six comparisons include hierarchy, metadata,
positions, normals, retained nodes and oriented triangle connectivity.
The repeated occurrence test also checks strict torus face connectivity, normals and
retention, including independently placed toroidal supports. It compares the complete
public mesh for the occurrence whose neighboring planar faces already agree.
`toroidal-reference-face-orientation.test.mjs` compares the complete first mesh of the public
`weldment_asm_solid.stp` assembly and three code-owned thin torus variants. The reference
original pass and source agree on the complete frontier, metric, 58 insertion outcomes
and oriented UV graph before conversion to XYZ. Preserving that winding removes twelve
individual triangle reversals on each affected shared-trim torus face.

No fixture identifiers, target mesh counts, coordinate tables or triangle templates
participate in the production algorithm.

A toroidal meridian query checks each healed physical wire's signed U opening before generating the next wire's projected curves. Wire validation accumulates oriented pcurve endpoint displacement, including children created by earlier topology replacements. Missing seam repair gives U mode priority when that winding spans one period. At that point the general U-seam path owns the face. A V-meridian query can return immediately, and the ordinary face context still provides every stored curve to its other consumers.
