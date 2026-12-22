# Reference names for bodies inside a product compound

A product label and a mesh label refer to different assembly objects. STEP representation reader retains a single transferred shape directly and combines multiple shapes into a compound. Assembly shape registration stores a non-assembly compound as one product shape. With the default `subshape name extraction = false`, that product label does not name each component solid or shell.

The wrapper's mesh name lookup calls shape name lookup on the emitted body. Its shape label lookup finds no individual body label inside that compound, so the reference mesh name is empty even though the hierarchy node retains its product name.

The JavaScript mesh builder previously copied the product name to every topology group. It now retains that name only for a single body, while multiple body groups use the empty subshape name. The same resolver supplies both serial meshes and cloned mesh jobs. Existing names for direct shapes owned by assembly labels remain in place, and serializer rules still supply the separate labels of related representations.

Code-owned STEP tests compare one, two, and three solids and shells against dist/WASM. The multi-body cases first fail because they expose the product name where reference exposes an empty string. A cloned, reverse-completion mesh-job case checks that scheduling retains the same label contract.

Verification: all seven code-owned cases, three existing AP203 product-label controls, and three related-representation controls pass. The strict gallery audit passes both affected connector models after the change. Two additional compound models now have matching names but retain separate geometry or normal differences in the current tree; matching labels does not establish full meshing parity.

Geometric-set surfaces follow the wrapper's separate standalone face mesh path. That class always returns an empty mesh name, including a single named surface under a named product. The resolver applies that same rule to standalone-face and geometric-set topology buckets. Two additional code-owned geometric-set cases first fail with a leaked product label and then pass with the reference standalone-face rule.
