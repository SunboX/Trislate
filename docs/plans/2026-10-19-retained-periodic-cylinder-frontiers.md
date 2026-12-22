# Retained periodic cylinder frontiers

The multi-bound cylinder path now keeps the retained pcurve evaluation and physical edge allocation through missing-seam composition, mesh repair endpoint ownership, mesh generation node registration and Watson frontier insertion. Contractible B-spline wires participate in the same process as analytic wires when the pcurve convex hull lies within one periodic patch. A spline requiring a cutting-line intersection is explicitly deferred to other samplers.

The previous four-bound/two-circle/two-B-spline dispatch and its prescribed pi-based boundary order were removed. The conical two-edge curve-count selector, its serializer copy and four-landmark endpoint canonicalizer were also removed; supported compound cones are selected from open connected curve chains. Full-rail cylindrical classifiers delegate to the same reference wire replay, removing their old edge-count exclusion and owner-pattern deferral. Boundary-only compound cones share the retained pcurve composer with the reference conical node registry and working-unit surface parameter subdivision metric. Conical range subdivision determines whether seam amplification or interior insertion is required; those cases remain on their existing surface-insertion sampler.

## Reference evidence

- Wire validation and missing seam repair distinguish periodic wires by their pcurve endpoint winding and leave contractible wires independent.
- Shell assembly cuts and translates physical pcurves instead of projecting an already sampled XYZ polygon again.
- Mesh initialization visits physical curve polygons, registers their retained UV nodes and seeds oriented links before insertion.
- The original meshing-pass diagnostics for AP203 face 1838 retained 171 nodes and 173 triangles, and their points matched the public dist output exactly. The former source UVs differed by up to 0.000158 because they were reconstructed from XYZ. Retained pcurves reduced that deviation to 3.6e-15 and restored the complete oriented graph and normals.
- The original pass for compound cylindrical faces 4802 and 1489 likewise matched dist points exactly. Reconstructed UVs differed at the first circular interior sample by 2.7e-15, changing cocircular diagonals. The retained physical-pcurve replay restored both public graphs.

- Compound conical face 6073 showed the same earlier divergence: XYZ reprojection changed slant-distance V by about 1.9e-10. The working pcurves restore its exact range metric, including deltaU 0.004670345134669704 and deltaV 0.9999999999999994, and the full public oriented graph.

## Verification

`test/src/compat/periodic-cylinder-pcurve-frontier-reference-parity.test.mjs` checks public positions, normals, oriented connectivity and retained node counts against dist. Cases include default and changed deflections, inch output, circular/line hole wires and synthetic rational B-spline/line hole wires with one, two and three holes, varied placement, rotation, scale and face sense. The periodic-frontier and separate-cone control suites pass 42 tests. Three additional existing full-rail/conical AP203 controls pass. Full repository and browser-gallery verification is performed by the coordinating task.

The periodic composer currently defers spline cutting-line intersections and conical seam amplification/interior insertion. Those cases retain their other sampler paths; this change does not claim reference parity for every deferred geometry.
