# Reference output-unit meshing

Assembly import sets the requested assembly document length unit before document transfer. Therefore reference geometry, pcurves, bounding boxes, projection tolerances and meshing budgets operate in the requested output unit. Converting only the final XYZ buffer cannot preserve Delaunay decisions or shading normals.

The first public-output sweep found mismatches on all eight combinations of two analytic models and centimeter, meter, inch and foot output. Default millimeter checks on the same models pass. Diagnostic WASM traces confirm that 3D bounding box retains its absolute `1e-7` gap in each requested document unit; the box and resulting deflection are computed after geometry transfer.

`LengthUnitUtils.transferUnitScale` now supplies source-to-requested-working-unit scale to topology preparation and sampler settings. Bounding-box expansion, ratio calculation, topology-repair precision serialization and reference curve budgets use that scale. An absolute deflection reaches the reference budget directly in the requested unit. The reference reader's tiny-ratio fallback remains one physical millimeter expressed in that unit. Standalone extrusion sampling consumes the already-transferred working quantities once, removing its previous second output-unit division.

Unit handling spans three stages.

- The importer sets the document unit before assembly transfer.
- Shape triangulation uses the expanded box average, absolute deflection and one-millimeter fallback.
- Curve sampling and parameter subdivision use the transferred coordinates.

The eight new full-model unit regressions initially failed. All eight now pass. The last foot-unit cylinder discrepancy came from converting an already evaluated reference pcurve coordinate back to document coordinates and then rescaling it: the round trip changed one UV bit and selected two different diagonals. Retained working UV provenance now survives endpoint healing, node allocation and range scaling, so the triangulator consumes the original working coordinate. The focused provenance and unit batch passes 23 tests; all 21 existing unit, conversion, revolution, torus and standalone-extrusion checks also pass after correcting the extrusion's duplicate conversion.

This is scoped evidence, not a claim that all parameter combinations or models have reference parity.
