# Bounded original-pass boundary diagnostics

The shared curved-boundary regression observes the ordinary reference import pass with `recordOriginalMeshingPass`. It selects both source face IDs and serialized output face IDs, and disables control, surface and frontier replay histories. The importer still meshes each complete owning shape, preserving shared edge budgets, while the collector retains only the selected face records.

Before comparing JavaScript edge polygons, the test checks every selected reference output's unrounded positions and complete triangle buffer against dist. Edge polygons then come from the original face's `edgePolygons.nodes`, indexed into that same face's `points`. Transfer-time or selected-face replay records are not used as a substitute for the original shared polygon. Existing endpoint, point-count and per-point tolerances remain unchanged.

Diagnostic tests and the trace CLI use a matching JavaScript loader and WASM binary from
`build/wasm/Release/` under `CAD_REFERENCE_ROOT`. The default root is `reference-builds/`
in this checkout. Set `CAD_REFERENCE_DIAGNOSTICS_DIR` to select a directory or
`CAD_REFERENCE_MODULE` to select the loader directly. During a rebuild, point the loader
at a stable snapshot so a test process cannot mix files from different builds.

`TraceAnalyticSurfaceParameters` also accepts positive-radius cone descriptors and an optional
`bounds: [uMin, uMax, vMin, vMax]` request. The returned `bounds.min/max` are direct zero-gap
analytical cone bounds results in the input geometry's working coordinates. This isolates
reference support bounds and their radius tolerance test from STEP transfer and shape healing.
