# STEP import performance in 0.0.75

## What changed in SRC

- STEP number parsing handles the common decimal form directly. Linked argument arrays carry their ownership marker on the array, and style discovery gathers presentation records in one traversal. These changes apply to both strict and recovering reads.
- The wire healer compiles a projected B-spline pcurve once and uses that snapshot to create independently writable owner curves. Circular edge discretization also shares private interior evaluations at the same parameter and working scale. Endpoints retain their topological vertices. Geometry exposed to callers continues to support edits.
- Standalone faces now transfer B-spline trims with the uncertainty of their own STEP representation. When a document contains multiple representations with different uncertainties, a standalone face and the same face in a shell now use the same precision. A regression compares both against the transferred parameters.
- Cylinder wire lookup reuses a healed wire only while its projection bounds and working units agree. B-spline UV evaluation can write the two coordinates that wire classification consumes. The surface extrema cache reuses its last grid key while the support and coordinate axes still agree.
- Ellipse-to-cylinder projection still computes each owner's station parameters and UVs, including its endpoint continuation. When all stations match a previous fit exactly, the interpolator can reuse the cubic coefficients and give the owner its own copy. This uses the same bounded storage as the other prepared curves.
- Delaunay refinement remembers the three ordered node IDs of a settled triangle while those registrations are immutable. Replacing an element or changing its nodes invalidates the match. The circumcircle selector can exclude a page of circles using a conservative distance bound. It still visits accepted circles in reference order and removes deleted circle bindings when their cell is visited.
- Planar circular boundaries use the edge tessellator for each arc. This removes a special path selected by the presence of two different arc radii. The minimum-size check for splitting a curve on its surface now follows curve tessellation setup. Generated curves with different radii, sweeps, orientations and units exercise the same implementation.

## Comparison method

The eight comparison pages contain 233 STEP files. Each page uses the same file, meshing parameters, materials and camera for the JS and WASM cards. The comparison covers complete public results, including hierarchy, face ranges, colors, positions, normals, indices and unused nodes. The browser check also compares the displayed pixels. The files and the shipping WASM binary are fingerprinted for the run.

The parameter matrix uses defaults, coarse absolute deflection (15 mm, angular deflection 3) and inch output with relative deflection 0.001 and angular deflection 0.65 on all 233 files. Seventeen representative files each receive six additional checks covering centimeter, meter and foot output. For each unit the checks use relative deflection 0.001 and the absolute equivalent of 0.1 mm, both at angular deflection 0.5. All angular values are in radians.

The five source-correct differences all belong to STEP Tools AP203. `filler`, `piston` and `tork` contain oriented face references that the shipped WASM drops. The STEP extrusion in `socks` measures 0.6 inch (15.24 mm). In `st203-bapl`, using the source-directed ends of closed curves keeps the resulting triangles on their faces. The geometry checks for these five files use the archived source-correct output. [Oriented faces](2026-11-19-oriented-step-face-references.md) · [Extrusion units](2026-11-19-step-extrusion-and-wire-reference.md) · [Closed-curve ends](2026-11-19-step-wireframe-reference-views.md)

## What the two timing measurements cover

The warm benchmark runs the previous JS bundle, the current JS bundle and the same WASM build in dedicated Chrome workers. For each file, each engine runs an untimed warm-up followed by three imports in rotating order with saved results disabled. The tables sum the median worker import time for each file. Network transfer, scene construction and drawing are outside this interval.

The gallery clock starts at navigation in a fresh browser context. For each engine it stops two animation frames after its last card becomes ready. This includes engine startup, file fetching, worker queues, transfers and scene setup under the real gallery scheduler. Only the initial viewport can paint during this measurement. A separate pixel check scrolls every pair into view and checks the rendered canvases.
