# Reference extrusion pcurve cache and wire replay

The first changed-deflection extrusion divergence was a generated connector's first U projection, despite matching 3D edge parameters and positions. Reference shape processing reads its transfer precision from a string map (six significant digits); using the unrounded document uncertainty changed the extrema grid before the endpoint Newton solve. Connector projection now uses the existing `repairPrecision` setting.

The subsequent endpoint differences came from three distinct reference stages:

- Wire initialization composes face and bound orientation before edge curve repair generates missing pcurves. The generation order determines which previous-edge endpoint seeds are available.
- Projected line construction matches endpoints with its working-unit squared precision, bounded below by squared linear tolerance. The pcurve fit retains only its latest two raw projected endpoints, with its projection traversal order. A normalized stored line can evaluate to a slightly different endpoint; that evaluated value must not replace the raw cache seed.
- Wire registration orders the forward face's wire. Face boundary repair then copies neighboring pcurve endpoints in that order. Mesh initialization allocates mesh nodes in increasing curve parameter order, independently of the classifier's oriented traversal.

The extrusion sampler now reproduces those stages separately. Straight pcurve descriptors retain their raw projection probes. The boundary classifier retains its oriented UV loop, while serialization uses the reference curve-order node allocation. There are no model identifiers, target counts, stored coordinate tables, or prescribed triangle layouts in these rules.

Validation includes the three public A14 extrusion failures at angular deflections 0.25 and 1 and centimeter output, comparing positions, normals, and complete oriented triangle connectivity against dist/WASM. The existing SMD thin-wall regression covers twelve faces and additionally checks reference local node allocation. Closed-shell, empty-grid, changed-deflection, dense-strip, and reference-frontier controls cover the neighboring extrusion paths. The rear spring reference range, counts, and areas also pass in a fresh import.

A gated reference trace was added at the mesh visitor's input and ordered wire data output so allocation order can be distinguished from output-face traversal. The diagnostic build's selected extrusion positions and triangle indices were verified exactly against dist before using that trace. This focused work does not establish complete gallery parity or complete rear spring graph parity.
