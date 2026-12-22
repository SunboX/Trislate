# Cylinder fallback meshing settings

Single-circle compound cylinder trims now pass the active meshing settings into their boundary
fallback. The previous caller omitted that argument, so the constrained cylinder triangulator
received no deflection, reference unit scale or occurrence transform. It triangulated raw U/V
coordinates instead of the metric established by cylindrical parameter subdivision.

Reference cylinder triangulation scales the angular coordinate using the circular deflection step
and axial length. Dropping that metric changed most diagonals on compound curved trim boundaries,
even when vertex positions and triangle counts remained identical. Passing the existing settings
restores the generic metric without adding a model-specific rule.

The fresh reference audit of the existing AP203 valve-case assembly identified three affected
cylindrical faces, with 36, 35 and 35 retained boundary vertices. After this correction and the
shared single-circle pcurve preservation change, all 415 faces match the gallery comparison and
the assembly counts and hierarchy remain identical to the checked-in reference importer.

The archived cylinder test (`79b3499ecd01:test/src/mesh/ap203-single-circle-cylinder-range.test.mjs`) compared the complete oriented
triangle graphs against fresh checked-in WASM imports at default settings and at absolute
deflection 0.5 millimeters with angular deflection 0.4. Coordinates are compared at 1e-6 precision.
The test failed before the settings argument was restored and passes with the correction.
