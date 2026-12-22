# STEP wire intersections in 0.0.84

## What changed

The edge intersection check passes the earlier edge to the 2D intersector first, including at a wire's closing joint. The next joint can therefore query exactly the same ordered pair.

[AdjacentPlanarWireHealing](../../src/brep/planar/healing/adjacent-wire-healing.mjs) retains the most recent intersection result within one wire in the tolerance-only pass. Reuse requires both ordered edge occurrences to be the same objects. Their pcurves, trims and intersection precision remain fixed throughout that pass. The closing joint reads the parameters in reverse order. Both joints still check physical vertices, measure 3D deviations and update tolerances independently. The result expires when the wire ends.

The [regression test](../../test/src/brep/ordered-wire-intersections.test.mjs) intersects two synthetic quadratic arcs with distinct parameter domains. It checks both crossings against the reference trace, observes the order of the physical parameter reads and requires a fresh solve in the next pass.

## Measurements

The [42 inputs](evidence/README.md#2026-12-19-084-intersections-csv) are the positive cold-time gaps from the [0.0.83 comparison](evidence/README.md#2026-12-19-083-cold-csv). Counting calls to `PlanarCurveIntersections.intersect` during one default import per model gave 6,350 calls in 0.0.83 and 6,107 in 0.0.84. Calls fell on 20 inputs and stayed level on 22. All 42 complete results matched 0.0.83 exactly. For 39, they also matched shipped WASM directly. The other three matched reference imports with [explicit face occurrences](../../test/src/helpers/explicit-face-occurrences.mjs). Only the in-memory diagnostic inputs to WASM changed.

A five-round [fresh-worker check](../../tools/browser-bench/cold-worker.js) compared the two JS bundles. The table shows median engine load plus first import in milliseconds. Other work was running during this short sample.

| Model | 0.0.83 | 0.0.84 |
| --- | ---: | ---: |
| `tork.stp` | 1,511.4 | 1,510.2 |
| `piston.stp` | 397.6 | 387.2 |
| `M5` | 288.1 | 288.6 |
| `M9` | 253.8 | 253.2 |
| `S43` | 173.0 | 169.4 |
| `0603.step` | 155.2 | 155.2 |
| Sum | 2,779.1 | 2,763.8 |

The sum of first-call medians excluding engine load moved from 2,570.8 to 2,570.2 ms. This sample establishes a reduction in duplicate work. It does not establish a consistent end-to-end speedup. The latest full timing comparison with WASM is [0.0.83](2026-12-19-step-import-0.0.83.md).

## Verification

The 233 gallery inputs produced 699 public results across [three parameter sets](../../tools/perf/parity-digest.mjs#L37). They cover the defaults, absolute deflection of 15 with a 3 radian angle, and inch output with a bounding box ratio of 0.001 and a 0.65 radian angle. All matched both the 0.0.83 output and the repository's [reference digests](../../tools/perf/reference-digests.json). Of those, 685 matched the shipped WASM results directly. The remaining 14 matched reference output on the same [equivalent diagnostic inputs](2026-12-19-step-import-0.0.83.md) used for the previous release.

All 466 cards rendered across the eight comparison pages. All SRC frames were unchanged from 0.0.83. Images matched WASM pixel for pixel on 229 of the 233 models. All 37 calibrated views stayed unchanged. Scroll, mirrored rotation and resize checks passed.
