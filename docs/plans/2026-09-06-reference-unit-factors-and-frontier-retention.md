# Reference unit factors and frontier retention

## Required behavior

Imported geometry, meshing parameters, and retained nodes must follow the reference algorithms. Unit names and counts of particular edge types cannot substitute for the numeric STEP declaration or actual mesh allocation.

## Reference evidence

- Unit conversion factor calculation resolves a conversion-based unit's measure and SI prefix, then computes its length factor. Its label does not determine the factor. Assembly import chooses the requested output unit before STEP transfer.
- Mesh initialization registers every sampled pcurve point and records each resulting frontier node in the used-node map. Triangle collection adds referenced interior nodes. Node export then emits the registered nodes. It does not append arbitrary copies to match a target count.
- Periodic wire shift correction translates connected pcurves by surface periods before the mesh healer joins their endpoints. This applies to elliptical and B-spline pcurves as well as straight pcurves.

## Changes

Source-to-output coordinate conversion and absolute meshing deflection now use the declared numeric length factor. Previously, an unfamiliar conversion-based unit label was normalized to a familiar name and that name incorrectly determined geometry scale and the document-space deflection.

Removed arbitrary duplicate padding from planar, open-cylinder, and linear-extrusion paths. Removed the planar ten-edge/fourteen-edge predicates and the cylinder eight-segments-per-rail predicate. The corresponding helpers and numeric padding arguments are gone. Actual retained frontier nodes remain the source of vertex payloads.

Cylinder wire healing now shifts all supported pcurve chains before endpoint matching. Skipping an ellipse whose U range straddled zero made the healer join the wrong ends of a circular/elliptical wire. The corrected public face has the reference complete oriented triangle graph.

## Verification

- Eighteen translated, scaled, and reordered planar loops around both former edge-count gates match unchanged WASM positions, normals, and complete oriented triangle graphs. Restoring the old predicates reproduces two invented vertices in both gated families.
- Thirty synthetic conversion-based unit imports cover three numeric factors, arbitrary or misleading labels, five output units, and relative/absolute deflection. Reference full mesh geometry matches, and baseline cube-unit tests pass.
- The custom-unit torus reproducer also matches the reference mesh count and position multiset after the numeric-factor correction.
- Nine standalone extrusion parity/unit tests pass after removal of duplicate padding.
- The mixed circle/ellipse cylinder regression matches unchanged WASM connectivity. All 89 face summaries of its complete AP203 assembly now match; other triangle-graph differences in that assembly remain under investigation.

These checks establish the listed fixes. Full gallery-wide connectivity, normals, and parameter parity remain separate acceptance requirements.
