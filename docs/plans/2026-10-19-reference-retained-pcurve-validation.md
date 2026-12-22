# Retained pcurve validation and placed owner bounds

The reference same-parameter tolerance check evaluates the transferred 3D curve and
its retained 2D pcurve on the supporting surface at the same parameter. A nearest
surface projection measures a different representation. Periodic coefficient
translations performed during transfer and wire healing must be retained before
the tolerance is measured.

## Reference sources

- Approximation error check uses 23 control parameters, with
  `((22 - i) * first + i * last) / 22` arithmetic. Maximum distance calculation enlarges the
  largest distance by `1.00001`.
- Periodic wire shift correction, edge range copy, and missing-seam
  transfer determine the retained pcurve branch before that validation.
- Shape bounding box expansion bounds each nonplanar face through its restricted surface and
  planar faces through their 3D curves. Placed B-spline extraction transforms
  Spline poles before 3D curve bounds computes a curve box.
- The importer expands the final box limits by its stored gap, averages the three
  spans, and applies the requested relative deflection.

## Implementation

`reference-shared-parameter-validation.mjs` evaluates both retained adaptors in working
coordinates. The owner-specific torus context reconstructs transfer and healing
without a meshing budget. Its immutable pcurves are cached by owner face, working
scale, and transfer precision. Tolerance caches include owner identity because
two owners can retain different periodic coefficient branches. The result is
converted back to document coordinates before it enters shape tolerance maps.
Other surface transfers still use their existing validation paths.

Placed bounds now accept planar spline trims. Spline control points are placed
before curve sampling and pole clipping; an aggregate local AABB is insufficient
because rotating its corners can introduce extrema absent from the placed curves.

## Evidence and acceptance

- Three code-owned polynomial/rational curves exercise same-parameter validation
  with varied retained intervals, scales, and rigid placements. Their reference point evaluation
  oracle comparisons pass, alongside invalid-interval handling.
- The public shared torus edge regression reproduces reference tolerance
  `0.00022078381342383713` exactly. The prior nearest-projection result was
  `0.00022078381342461703`.
- Two independently generated planar spline trims, rotated by different angles,
  match the compiled reference curve boxes.
- The public owner regression matches all six expanded reference box limits and the
  relative deflection `0.01079392387975753` exactly. The previous aggregate-box
  fallback produced `0.010793923879757543`.
- The complete target torus face passes strict comparison against the unchanged
  dist library: 970 retained nodes, 1,756 triangles, no unmatched joint nodes,
  and equal oriented connectivity. This is bounded face acceptance, not a claim
  that the complete AP203 gallery has reached parity.

The production rules contain no fixture identifiers, coordinates, target counts,
or geometry fingerprints. Reference values above are test evidence only.
