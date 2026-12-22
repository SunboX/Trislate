# Reference planar physical-wire ordering

## First divergence

A planar annular-sector boundary can share a circular arc with a periodic cylindrical owner. Topology repair's seam composition replaces the arc with independent physical edges, including separate parameter intervals on opposite sides of `2*pi`.

The source sampler retained both replacement polygons but sorted them into one original-edge parameter array before wire ordering. That array begins and ends at the seam instead of the source arc's endpoints. Its inferred direction, analytical area, classifier traversal and frontier-link orientation were therefore incorrect. The observed reference face retained thirteen nodes and eleven triangles; the source allocated thirteen nodes but accepted only two triangles.

The original reference pass was traced without targeted remeshing. Its `edgePolygons` confirmed five physical edges and the two independent circular parameter intervals. Source and reference used the same meshing deflection and replacement sample parameters before wire ordering. This identifies physical topology reconstruction as the first divergence.

## Reference-derived change

`reference-planar-physical-wire.mjs` expands retained split ranges before forward-face composition and wire ordering. Each physical pcurve preserves increasing-parameter allocation and its separately resolved traversal direction. Original vertex identities come from topology and periodic source parameters; replacement endpoints use their source edge and periodic split parameter. Mesh repair runs only when a physical edge shares topology vertices with both neighbors.

The planar classifier, analytical area and node allocator consume the physical occurrences independently. They do not join disconnected parameter intervals, insert a false closing segment, or infer one direction for all replacements. Unsplit wires retain their existing path. This change contains no model identifiers, counts, coordinate tables or target triangulations.

Integration exposed a second ordering issue for reversed split circles. Topology replacement flattens replacement children in stored container order; reversing the parent edge composes child directions without reversing those children. Separately, wire initialization prepends edges of a reversed wire. The initial JavaScript reconstruction applied a parent-edge child-order reversal as well. Original-pass `mesh_visitor_input`, `mesh_visitor_wire_data`, mesh repair and allocated edge-polygons traces identify that extra reversal before any Delaunay decisions. The physical-wire builder now preserves replacement insertion order and applies the reference wire-container rule separately.

## Verification

- The public planar regression failed before this change and passes against checked-in WASM for default, custom, inch and foot output settings.
- Six code-owned sector tests vary arc angle, radius, rotated UV frame and forward-face reversal. They verify topology connectivity, physical occurrence retention and exact healed endpoint continuity.
- Two additional complete-model controls cover reversed closed split circles and a split circle whose copied range extends above `2*pi`. They failed under the extra reversal and pass with reference replacement-container ordering. The other two related complete-model variants also pass.
- Thirty-one focused and neighboring checks pass, including reference planar ellipse, semicircle, faceted multiwire and shared-boundary controls. Full gallery and repository checks remain required for overall importer acceptance.

This addresses one planar topology divergence. It does not establish complete AP203 parity.
