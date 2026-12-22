# Replay circle lifetime during node compaction

The AP203 B-spline control path could fail on a later Watson insertion after an earlier batch compacted its node buffer. The compaction pass removed a replay triangle whose links no longer survived, but removed only its element-map entry. Its live circle remained in the cell filter. A later selection returned that deleted element, and resolving its edge IDs threw before the importer could return geometry.

Invalidate the circumcircle before removing a triangle from the mesh. Mark its radius negative so that the next containment query purges the circle from each cell it visits. The JavaScript replay already implements that contract in `deleteReplayStateTriangle`; compaction must use the same helper.

This is a shared mesh-state correction. It does not introduce selectors based on a file, topology fingerprint, coordinate, or requested output count. It also does not skip missing candidates, substitute a fallback triangulation, or claim full reference meshing parity.

The public regression imports the repo-owned AP203 assembly through both readers and requires the JavaScript reader to retain a renderable result after repeated control batches. Its initial run fails with `success: false`; the captured underlying exception is `Cannot read properties of undefined (reading 'edgeIds')` in replay candidate resolution.

The diagnostic reference build was checked against the dist reader before use: all triangle indices and face ranges match, and every diagnostic position and normal equals `Math.fround` of the corresponding dist value. The diagnostic API exports float32 buffers; dist exports rounded numeric arrays.

After routing compaction deletion through the shared helper, the public regression passes, including the complete reference mesh-name list. The focused polygon-replay and replay-link-index suites pass all 29 tests. Full geometry parity is outside this deletion-lifetime regression.
