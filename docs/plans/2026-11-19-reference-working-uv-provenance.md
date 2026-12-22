# Reference working UV provenance

The edge sampler evaluates the stored 2D curve at the edge parameter and retains both coordinates. Mesh initialization registers the stored U and V with the matching 3D edge point. Both ordinates belong to that particular parameter on that physical curve.

SRC can expose the UV in document units while retaining the original working ordinates. It reuses them when the requested scale and all document coordinates still match the captured numbers, including signed zero. Shortened arrays and missing own ordinates invalidate the association. A copy checks the values that were actually materialized. This matters when a caller exposes numeric components through getters that change between reads.

The regression evaluates distinct stations of a curved trim on an oblique extrusion in both orientations, using the original reference pcurve and registered surface. `working-uv-owned-storage.test.mjs` separately exercises mutation, generic and typed vectors, preserved independent results and signed zeros.
