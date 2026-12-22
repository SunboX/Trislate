# STEP face colors in placed assemblies

The reference WASM reader looks up face colors from the presentation styles in assembly coordinates. The map follows the location of each occurrence, including
when an assembly uses the same part multiple times. SRC resolves direct styles by source
face ID and carries them through occurrence serialization in `brep_faces[].color`.

The backport retained the original build configuration and geometry kernel revision to keep
the meshing baseline stable in public comparisons and regression tests.

## Reference build and placement checks

The original Release build used Emscripten 3.1.69, bridge revision
`5b957cac53f536028c1ed73a3295bb2ca77aa783` and geometry kernel revision
`c540f316ba169a8735423746d7b0a39e9c2cc82a`. The face-color patch changed the
style lookup for placed assemblies. A comparison requires the matching JavaScript
loader and WASM binary in the reference root's `dist/` directory.

`ESP_12.step` provides a placed assembly regression. Both engines should emit 2,240 explicit
face overrides and 17 colors. The declared `#CBD2EF` base color is overridden on every
face of the two solids that specify it. Connector and mapped-item fixtures also check
face-color assignments in both engines.

## OBJ export

The STEP reader transfers the styles to the assembly. The native exporter applies those
colors to OBJ triangles and writes linear RGB diffuse materials in `result.mtl`.
Each source face can override its mesh material. Keep the two output files together.

The recorded native Release build used eight parallel jobs.
