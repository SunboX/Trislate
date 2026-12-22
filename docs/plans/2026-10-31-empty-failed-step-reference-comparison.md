# Empty and failed STEP imports against reference WASM

The October audit compared 1,309 empty or failed imports from the [archived STEP inputs](evidence/README.md#archived-recovery-inputs)
with the public WASM reader. Caching was disabled. Both engines used default import
parameters. Reference transfer and meshing diagnostics used the full healed shape,
rather than isolated raw faces.

| Reference result | Cases |
| --- | ---: |
| Valid, finite surface triangles | 82 |
| Successful import without triangles | 933 |
| Failed import | 292 |
| Non-finite geometry | 1 |
| Triangles with zero world-space area | 1 |

All 82 valid reference surface cases now render in SRC. The zero-area exception,
Gp008, has 25 reference nodes and six triangles entirely on one straight line. Its
reference thumbnail can contain raster fragments, but it contains no surface area;
SRC keeps it empty. Gn090's reference output contains non-finite coordinates and
is not treated as a valid reference surface.

## General repairs

- STEP record recovery retains reference duplicate-entity and local-reference
  semantics, including malformed string recovery. Representation traversal now
  handles finite surfaces in geometric sets, composite surfaces, oriented shells,
  void shells, face-based surface models, and AP242 tessellated faces.
- Curve and surface transfer repairs malformed periodic knot vectors, missing
  Bezier knots, finite natural bounds, projected line intervals, and copied curve
  ranges. Supplied pcurves undergo independent validation before entering the
  generated-pcurve cache.
- Stateful projection now retains reference endpoint cache provenance, including
  interior cache hits during the four-point line test. Periodic projection uses
  the retained shifted pcurve, and doubly periodic holes receive natural outer
  boundaries through the reference free-interval rule.
- Reference STEP adjacent-vertex binding precedes wire connectivity repair. Straight planar
  retracing notches use notched edge detection' angle and 23 projection probes;
  shared replacements retain physical edge fragments and original 3D curve ranges.
- Wire publication preserves occurrence orientation for open cylinder links.
  Internal retracing links retain reference fixed-edge semantics. Frontier node IDs
  remain stable through refinement, including unused boundary nodes.
- Reversed closed conics now reverse their retained interior samples together
  with the endpoint parameters. Gp013 consequently matches reference positions,
  normals, connectivity, triangle order, unused nodes, and public metadata.
- Surface parameter subdivision's plane-resolution fallback preserves very short axes.
  Reference-equivalent thin faces survive translated and unit-converted inputs.
- Unbounded auxiliary lines contribute reference open bounding-box sides even when
  they produce no rendered faces. Unbounded coordinate detection, its angular test, and
  infinity cutoff determine the bounds. This restores the reference relative
  meshing budget; M202 now matches the complete reference public result exactly.

- Adjacent opposite occurrences of the same physical edge are removed only when
  their bounded working pcurves coincide. This follows notched edge detection' full
  repeated-edge branch while retaining distinct periodic seam banks. Cone apex
  Reconstruction then uses the healed rim; Tfa205 and Tfa240 match reference public
  geometry and hierarchy exactly.
- Collapsed 3D curve lines can retain a valid periodic pcurve on a spindle torus.
  pcurve validation, degenerate edge repair, and missing seam repair determine the surviving
  latitude and companion V range. The generated meridian uses the reference C1
  approximation and tangential-deflection sampler. Geometric bounds's degenerate-torus
  bounds determine its relative meshing budget. Gs123 now matches reference render
  attributes, triangle connectivity/order, and unused-node retention.

Production rules depend on transferred topology, pcurves, ranges, geometry, and
reference tolerances. No model identifiers, topology fingerprints, target counts,
coordinate tables, or per-file fallback rules were added.

## Whole-gallery and geometry checks

The archived tests cover empty imports (`aa341edd92a0:test/src/compat/empty-import-reference-recovery.test.mjs`),
boundary nodes (`aa341edd92a0:test/src/compat/reference-boundary-node-retention.test.mjs`) and
wire repair (`aa341edd92a0:test/src/compat/reference-wire-topology-repair.test.mjs`).

The final fresh-worker browser sweep attempted all 2,590 files with caching
disabled and a 30-second limit per file:

| SRC outcome | Cases |
| --- | ---: |
| Rendered | 1,335 |
| Empty | 1,198 |
| Blank thumbnail | 28 |
| Failed import | 29 |
| Invalid geometry buffers | 0 |
| Timeouts | 0 |

Relative to the preceding 1,247-render baseline, 97 previously invisible files
now render. Eight previously rendered cases now correctly produce no geometry
where reference is also empty. N154 now retains the exact reference four-node,
two-triangle thin face; that face remains blank at thumbnail scale.

Regression investigation checked 18 formerly rendered cases directly against
reference, recovering all ten with valid reference surfaces. Across those ten controls
and the original 82 surface cases, 71 public geometry/hierarchy results match
reference exactly, including node and triangle order. SRC's additional recovery
diagnostics are excluded from that comparison. Gs105 and Gs123 additionally match
Float32 render attributes and directed connectivity: the former has one coordinate differing by one double-precision
ULP, and the latter has a maximum coordinate difference of about 6.2e-15.
The other 19 valid surface results retain tessellation, attribute, or connectivity
differences; recovery does not establish complete numerical agreement across the entire geometry pipeline. Gp181
retains reference positions, node/triangle totals, occupied extent, and material
area, while shading/connectivity differences remain recorded.

Tests exercise open crossing wires, self-crossed spline loops, periodic natural
bounds, failed supplied pcurves, confused vertices, thin notches across units,
unbounded auxiliary lines along different axes and oblique directions, and
reference public geometry comparisons. Synthetic cone and spindle-torus cases vary
radii, slopes, placement, and rotation. The varied torus cases retain reference
node/triangle counts and Float32 positions; remaining double-precision roundoff
accompanies different grid-cell diagonals and accumulated normals, so material area is
checked at the reference default relative deflection rather than asserting complete
connectivity parity. The original spindle regression requires strict reference
render parity.

The focused recovery tests passed all 106 checks, and the conical regression group
passed all nine checks. The final consolidated `npm test` run covers 4,555 tests:
4,539 pass, zero fail, 11 are skipped, and five remain TODOs. The source-module
line-count check also passes. Production source remained unchanged throughout
the final test and browser runs.

Local audit data and rendered comparisons are under
`output/playwright/empty-failed-reference-audit-20261030/`. Key artifacts are
`audit.json`, `public-parity-geometry-final.json`,
`public-parity-exact-verification.json`, `gallery-geometry-final.json`,
`gallery-geometry-final-summary.json`, `npm-test-geometry-final.log`,
`final-reference-comparison.png`, and
`remaining-reference-differences-final.png`. These generated artifacts are
ignored by Git. Changes remain local and unpublished.
