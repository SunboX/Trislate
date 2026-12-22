# Spherical boundary and Delaunay parity

The mixed spherical trim path now derives its edge polygons, interior nodes and Delaunay metric from the source geometry and meshing settings. It no longer recognizes rounded radii, mirrors stored XYZ tables, forces a 21-node boundary, or selects a fixed 10-by-5 grid.

## Reference evidence

## Boundary sampling and triangulation

- Curve tessellation setup applies half the edge angular and linear deflections to the 3D tangential-deflection sampler.
- Pcurve deflection checks and recursive segment subdivision retain additional circular and B-spline parameters required by the non-planar pcurve.
- Spherical surface node generation derives staggered rows from the sphere radius, requested deflection and trim range.
- Surface length estimates along U and V determine the parameter scaling used by the Delaunay predicates in the face basis.

The existing JavaScript implementations of those algorithms are reused. Boundary samples now retain their generated pcurve UVs instead of projecting the stored 3D coordinates again.

The diagnostic build could not resolve the historical STEP entity IDs. The original trace command (`79b3499ecd01:docs/plans/2026-09-06-spherical-reference-boundary-parity.md#L19`) therefore selected output faces 21, 39, 63 and 99 of the archived component (`79b3499ecd01:test/testfiles/pcb-components/0805.step`).

Normal diagnostic import and checked-in `dist` import agree on these face counts; their coordinates differ by at most approximately `3.9e-8`, consistent with the checked-in output's Float32 storage. The checked-in `dist` module remains the regression oracle.

## Before and after

| Output face | Vertices / triangles | Wrong triangles before | Wrong triangles after |
| --- | --- | --- | --- |
| 21 | 36 / 49 | 0 | 0 |
| 39 | 36 / 49 | 2 | 0 |
| 63 | 35 / 47 | 0 | 0 |
| 99 | 34 / 45 | 0 | 0 |

The old boundary tables reproduced only the original dimensions and ignored requested tolerances. Replacing them with the existing generic curve sampler retained their reference boundary node counts and coordinates. The two remaining wrong triangles were traced independently: feeding exact reference UVs into the previous triangulation still reproduced the error. Applying the reference range splitter's face-basis metric removed it. For example, output face 39 uses different axis deltas, approximately `11.5646472411` and `10.0015821665`.

## Verification

`spherical-boundary-sampling.test.mjs` (`79b3499ecd01:test/src/mesh/spherical-boundary-sampling.test.mjs`) checks:

- Reference boundary node counts and positions, derived from the mesh's frontier edges.
- Rotation, translation and scaling by 3.7, with correspondingly scaled tolerances.
- A finer linear and angular tolerance against a fresh checked-in reference import.
- Full reference vertex sets, triangle counts and triangle connectivity for the mixed spherical faces, including their transformed copies.

The transformation is applied to linked geometric entities in memory. It adds no opaque CAD fixture and uses no source identifiers in production dispatch.

Focused verification completed with 9 passing tests across the new boundary suite and the four existing spherical suites. The complete `0805.step` face audit reports 270 compared faces and zero summary mismatches.
