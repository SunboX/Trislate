# B-spline construction and numeric validation

## Scope and acceptance

The SRC STEP reader must settle on damaged B-spline supports without entering
an invalid evaluator, preserve reference sampling when numeric comparisons are
unordered, and never report successful meshes containing non-finite positions or
normals. These rules use knot structure and numeric validity, with no model names,
labels, coordinate tables, target mesh counts, or topology fingerprints in production.

Acceptance in October covered five [archived STEP inputs](evidence/README.md#archived-recovery-inputs),
independent pole grids, extreme curve poles and the source suite at that revision. A successful
render alone does not establish geometric correctness or reference parity.

## First divergences and reference sources

### Surface construction

The three reported surface stalls have an interior multiplicity of degree + 1.
Their total knot counts are consistent with their pole counts, but the interior
multiplicities violate control point count. Reference STEP transfer therefore never
creates the surface; its requested face remains unresolved in the reference trace.
SRC previously constructed the invalid descriptor and entered meshing.

Surface control lattice validation in
B-spline surface checks axis degrees, pole
counts, and knot data. Its pole-count checks delegate to control point count in
B-spline curve evaluation:

- Nonperiodic endpoint multiplicities may be at most degree + 1.
- Interior multiplicities may be at most degree, including legal C0 surfaces.
- Periodic endpoints must agree and may be at most degree.
- Pole counts must match the corresponding nonperiodic or periodic sum.

SRC now applies those checks to both axes before expanding or evaluating a
surface. It also checks the rectangular control net, integer degrees and
multiplicities, finite knots, and the reference maximum degree of 25. Existing
STEP geometry conversion duplicate-knot coalescing and periodic detection remain in place.
Invalid supports are omitted, matching reference empty geometry for the reported
surface cases. This does not attempt to invent a replacement support.

### Tangential-deflection refinement

For the overflowing curve case, reference traces retain only the valid curve
endpoints after intermediate adaptor evaluations produce NaN. SRC previously
added intermediate nodes up to the refinement limit. The first divergent decision
is the final interval check in
adaptive curve sampling in
tangential deflection sampling.

Reference inserts a node only when `dmax > curvatureDeflection || amax > angleMaximum`
and both squared endpoint distances exceed the minimum. An inverted `<=` test is
not equivalent when one operand is NaN. SRC now preserves the positive reference
comparisons for both decisions. No extra refinement quota or numeric threshold is
introduced. The regression comparison checks positions, normals, connectivity,
triangle order, face spans, and unused-node retention against the shipped reference
reader, including an absolute-deflection setting and independent mirrored curves.

### Planar edge bounds and an infinite gap

The reference meshing trace for the overflowing curve records a raw face box from
`[-0.5, -0.5, 0]` to `[3.5, 0.5, 0]` and an infinite edge gap. assembly retains
the face because the box contains points. Its relative linear deflection is
infinite. An absolute deflection of `0.025` remains `0.025`.

Curve bounding box construction takes its initial extrema from the first sample.
3D bounding box update and the sag comparison retain prior values when a later
coordinate or distance is NaN. Applying these comparisons to the source and
transferred boxes preserves the finite limits that the surrounding edges supply.

Edge parameter consistency check first evaluates the curve adaptor.
Its polynomial cache overflows on this curve and the measured deviation is
zero. The final planar loop in edge parameter alignment then evaluates the
underlying B-spline curve directly at 23 parameters. Its squared distance
to the lifted pcurve reaches infinity, so the edge tolerance and the box gap
increase to infinity. SRC shares each lifted pcurve point between the two
checks and preserves their separate comparisons and enlargement factors.

The regression compares the exported hierarchy and complete ordered meshes
with the shipped WASM reader. The synthetic controls also compare the bounding
gap, average size and linear deflection against an original reference meshing pass.

### Public numeric contract

The other reported curve exposes an upstream numeric failure too: the shipped
reference reader emits non-finite normals for otherwise finite double coordinates.
indexed triangulation accumulates normals in float storage; extreme areas can
overflow before normalization. Replacing these normals or flattening the curve
would fabricate geometry rather than repair its topology.

After normal generation, placement, and output-unit conversion, SRC checks all
public position and normal components. If any is non-finite it returns:

```js
{
    success: false,
    error: 'STEP meshing produced non-finite position or normal values.'
}
```

No invalid buffers are returned, and finite output that matches the reference follows the
same path as before. This is an intentional safety difference from reference's
successful NaN result. It is rejection, not a claim to repair the extreme curve.
The check does not clamp finite coordinates, substitute normals, remove selected
triangles, or change the vertex graph.

## Regression coverage

The archived numeric validation suite (`aa341edd92a0:test/src/compat/bspline-numeric-validation.test.mjs`) covered the following cases.

- `Gn096.stp`: complete finite reference mesh parity, also with absolute deflection.
- `Gn090.stp`: explicit rejection; the reference normal overflow is verified.
- `Gs162.stp`, `Gs168.stp`, `Gs169.stp`: bounded worker execution and reference empty
  output. The worker deadline can terminate a synchronous regression.
- Independent U/V, quadratic/cubic, polynomial/rational invalid surfaces and
  legal C0 and periodic axis neighbors.
- Independent positive/negative extreme curve heights, mirrored pole geometry,
  an overflowing curve that reference reduces to endpoints, and a finite reference
  mesh that must continue to succeed.

The local package version was 0.0.50. No publication or WASM rebuild is implied.

## Verification on 30 October 2026

- Focused numeric-validation regression file: 4 passed.
- `CAD_TEST_CONCURRENCY=4 npm test`: 4,299 passed, 0 failed, 11 skipped,
  5 TODOs (4,315 total).
- Browser sweep: all 2,590 linked files attempted with cache disabled, default
  parameters, four importer workers, and a 30-second per-file deadline. Results:
  1,252 visible renders, 1,216 empty results, 83 import failures, 39 blank draws,
  zero invalid-geometry results, and zero timeouts. All 17 controls rendered.
- Four formerly rendered malformed supports now produce empty results; the
  shipped reference reader produces no meshes for each as well. This accounts for
  the lower visible-render total despite recovering the overflowing curve case.

The browser results include per-file metadata and render thumbnails. They are
renderability checks, not a corpus-wide claim of reference geometric parity. The
reported recovered curve was additionally checked against complete reference mesh
output in the regression tests. Comparison cache fingerprints were regenerated.
