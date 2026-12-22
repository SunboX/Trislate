# Reference planar wire healing

The STEP transfer can retain a different curve interval from the interval suggested by the source edge's endpoint order. For a B-spline closed within the model precision, 3D edge parameter adjustment can exchange the curve parameters while retaining the original topological vertices. The resulting vertex tolerance increase affects later intersection repairs. Endpoint projection, curve sampling and topology therefore need separate representations.

The new BREP helpers reproduce these reference stages independently of meshing:

- `reference-step-edge-parameter.mjs` contains the existing transfer-time B-spline projector. Its former sampler path re-exports the complete API for compatibility.
- `planar-wire-transfer.mjs` constructs planar pcurve adaptors in reference millimetres and preserves shared topology vertices.
- `reference-curve-intersection-polygons.mjs` follows 2D curve polygon, including parameter indexing, recursive resampling, deflection and polygon bounds.
- `polygon-interference.mjs` follows polygon interference test; the live reference polygon snapshots verify section points and ordered tangent zones.
- `reference-curve-intersections.mjs` resolves polygon events to curve parameters, using the isolated scalar projection helper for tangent-zone endpoints.
- `planar-wire-intersection-cuts.mjs` retains separate edge ranges, topology vertex tolerances and split precision. Conflating the split precision with a large existing vertex tolerance suppresses valid reference cuts.
- `reference-planar-wire-order.mjs` follows the 3D mode of wire ordering: four endpoint joins, reference tie ordering, loop construction and loop insertion.
- `planar-wire-graph.mjs` follows wire loop repair and its subsequent directed wire splitting. In reference, an open chain that exhausts every input edge without closing or losing its continuation is not appended by wire splitting.
- `planar-wire-classifier.mjs` and `planar-wire-orientation.mjs` retain the reference infinite-point and per-other-wire midpoint decisions. When a later midpoint disagrees with the first, reference still records the first containment before abandoning that wire's orientation decision. That state affects the other wires.
- `planar-shell-healing.mjs` preserves a shared edge replacement context, including split segments removed only from their planar owner. Opposite curved owners keep those segments and the same topological endpoint ownership.

`planar-face-intersection-healing.mjs` composes these stages and public topology construction now invokes it. Live regressions cover both the pre-orientation stage and ordinary reference healing: the isolated public AP203 face has the same six ordered wire edge lists and every edge has the same direction. All reference infinite-point classifications and classifications of the other wires' edge midpoints also agree. A separate full-model topology regression verifies the five free edges and all split ranges/endpoints on the three opposite curved owners.

Actual healed free boundaries are carried through mesh jobs to the serializer. The resulting `SHELL` label is derived from transferred topology. Internal transfer metadata is removed from the public result.

## Remaining integration

Public rendering and parameter-sweep parity remain under comparison. The orientation classifier's curve bounding boxes still need the exact reference 2D curve bounds arithmetic instead of initial samples. Further reference classification refinement is needed for uncertain near-boundary cases and singular/malformed wires. The scalar projection helper is being verified independently against the reference parameter search oracle, including singular tangents and refinement failure.

## Verification

The original focused tests included `planar-wire-transfer-reference-parity.test.mjs`, `planar-shared-edge-healing-reference-parity.test.mjs`, `planar-wire-order-reference-parity.test.mjs`, archived planar intersection test (`79b3499ecd01:test/src/mesh/planar-wire-intersection-cuts.test.mjs`), `reference-curve-intersections.test.mjs`, `reference-curve-intersection-polygons.test.mjs` and `planar-wire-loop-reference-parity.test.mjs`. Generated fixtures cover loop traversal directions and shuffled edge orders. Reference diagnostics are loaded from `build/wasm/Release`; the checked-in `dist` reference is unchanged.

## Shell orientation failure and observable face order

The healed planar wires can impose contradictory orientation requirements on the surrounding shell. Reference shell extraction scans oriented shared edges, consuming stored orientations in order. A face touching both matching and opposing orientations goes into the error-face sequence. Orientation repair exits that failure branch before replacing the shell, so the importer retains the healed input shell and its face order.

The JavaScript shell traversal previously interpreted any same-oriented edge pair as a successful repair and emitted its temporary DFS order. It now checks the reference oriented-edge bookkeeping and preserves the input shell when that repair fails. This restores all 669 source-face identities to reference order in the full shared-healing regression, while preserving the five reference free edges. Separate structural cases cover contradictory orientation cycles and distinct generated edge identities with coincident endpoints; generated split edges use their own identity, while POLY_LOOP edges retain reference endpoint-pair binding.
