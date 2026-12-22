# Reference frontier link order

## First divergence

A synthetic surface-of-revolution trim matched all boundary UVs, range metrics, initial triangles and initial triangle element IDs. Refinement retained the same final positions and oriented graph, but its emitted triangle sequence differed. The resulting float normal difference exceeded the existing focused regression's tolerance.

The first structural difference was already present in the initial frontier links. Node registration visits each curve's polygon in parameter order. Link insertion then reverses the segment endpoints when its pcurve orientation is reversed. Link allocation order and link direction must therefore be retained independently. The revolution sampler now uses the reference curve allocation order with material-oriented link endpoints.

The next difference was the deleted-link reuse queue. Frontier adjustment snapshots the frontier once before its two passes. The edge filter copies matching active links into a fresh packed map, and the passes visit that map. The JavaScript replay visited the material wire instead. On the synthetic trim this reversed seventeen deleted link IDs, changing later triangle allocation while preserving the final graph.

## Change and verification

The shared frontier replay now copies the live frontier links in reference domain order into a new `PackedMap`, then reuses its traversal for both passes. Reference map behavior determines the iteration; no topology count, sample coordinates or output template selects it.

Diagnostic replay reproduces the complete initial link IDs, all 47 queued deleted link IDs, and all 777 final triangle-index scalars exactly. The existing synthetic regression exercises ordinary and subdivided rails, taper, rotation, scaling, and default/custom deflection settings. It fails before the shared iteration correction and passes all six cases after it.

Compact whole-model reference audits and the projection-heap, replay-state and planar controls check for collateral changes. Full integration verification remains coordinated separately.
