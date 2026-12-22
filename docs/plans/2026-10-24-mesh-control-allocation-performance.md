# Reference mesh-control allocation performance

Work continues directly in the existing checkout. Earlier pcurve, ownership and exact-key changes remain in place. This change targets internal triangle-control storage and trace allocation; no fixture identity, topology fingerprint, target node count, fitted tolerance or triangle template selects behavior.

## Storage and traversal rules

A packed integer set stores keys in 32-bit masks. Insertion and deletion change individual bits. Iteration visits the least significant occupied bit first. The JS replay now uses those same packed masks instead of allocating a Set and sorting its members on each export. Reference bucket-growth and chain history remain unchanged. A private sorted bucket list is invalidated when bucket membership changes or the map rehashes. Direct read-only traversal exports triangles without allocating intermediate key/value pairs. Clones retain independent masks, chains and bucket-order arrays.

Triangle geometry calculation keeps its three link vectors as stack values. JS now computes those components as scalar locals, preserving every subtraction, product, sum and final normal division. Its existing working-unit length gate, UV-area gate and null-normal gate are unchanged. The supporting-line deflection path likewise retains squared point-to-line distance arithmetic without temporary direction, normalized-direction and cross-product arrays. Link traversal remains first-to-second, second-to-third, third-to-first.

With tracing disabled, the reference build skips triangulation snapshots before refinement and after each iteration. The ordinary JS B-spline trim producer now opts out of control-decision and full-triangulation snapshots. Its numerical control pass is unchanged. Explicit rational/control trace requests retain diagnostics; direct internal helper calls retain their previous diagnostic default. Synthetic polynomial and rational cases compare every live mesh/candidate field between the two modes, and check independent snapshot ownership.

Delaunay vertex insertion sorts its incoming node IDs and inserts them into the existing triangulation. The refinement loop now transfers its exclusively owned replay graph between control batches instead of cloning all links, triangles, circle maps and indexes for each batch. The lower-level borrowed-input insertion API keeps its ordinary copying default. Earlier diagnostic snapshots retain independent coordinate/index arrays, and regression coverage explicitly mutates the final mesh to check that prior snapshots remain unchanged. Node allocation, circle construction, cavity ordering, tolerances, constraints and connectivity are unchanged.

## Scope and verification

Package metadata is prepared as **0.0.45**; no publication is performed. Existing uncommitted work is preserved. Verification uses frozen combined production modules so concurrent work cannot mix revisions. The immediate performance baseline includes the same unrelated changes and replaces only this change's five existing modules with their pre-change copies; the additional scalar geometry module is absent from that baseline.

The eight requested browser pages initially completed all **466 cards / 233 pairs**, with no face-level mismatch reports. These page summaries supplement the reference buffer audit; they do not establish raw numeric equality.

Five new regression tests pass. They compare raw scalar arithmetic with the original vector expression across scales and exact degeneracy thresholds, verify trace-disabled mesh equality, and compare packed-map operations with compiled reference `TracePackedIntegerMap`, including all 32 bit positions, the maximum signed integer, sparse blocks, removal, rehash, clear and clone independence. The initial existing packed-map/control/circle regression run passed all 21 tests.

The frozen production modules passed `npm run test:src`: **3,707 passed, zero failed, 11 skipped and 5 TODO** (3,723 total). `npm run test:baseline` passed all **28** tests. No production file changed during these runs.

The expanded matrix passed **1,305/1,305 exact reference comparisons** across all six historical galleries and nine settings. The original galleries passed **264/264 strict rendering comparisons** in default, inch and foot units. All 264 complete signed-zero-aware source results are unchanged from the immediate baseline. The original galleries retain **64 pre-existing raw numeric differences** against reference (22 default, 22 inch, 20 foot); rendering equivalence does not turn those into bitwise equality.

All eight browser galleries were reloaded after the patch: **466/466 ready cards, 233 matching face summaries and 233 identical paired camera states**. Their five existing AP203 reference warnings remain. Representative paired screenshots were inspected. The isolated browser sessions were closed before final timing.

Final measurements and detailed reports are recorded in the adjacent results JSON. Trial elapsed times collected while other verification processes were active are diagnostic only and are excluded from final performance claims.

## Fresh-process timing

Three alternating before/after rounds measure import and tessellation with identical null parameters on Node 22.16.0, Apple M3 Max. Tests, reference audits and browser workers finish before timing. Each of the **78** measured imports independently passes strict reference rendering checks; every model keeps its complete signed-zero-aware source digest. The baseline includes the same concurrent unrelated changes and substitutes only the five pre-change modules belonging to this patch. Timings exclude file reads and importer initialization.

The seven original costly models:

| Model               | Before JS (s) | After JS (s) | Time reduction | WASM (s) |
| ------------------- | ------------: | -----------: | -------------: | -------: |
| LQFP64.step         |         9.527 |        9.511 |           0.2% |    2.748 |
| jack_in_the_box.stp |        10.315 |        8.638 |          16.3% |    2.129 |
| rear.stp            |        14.104 |       13.867 |           1.7% |    4.089 |
| st203-bapl.stp      |         8.455 |        8.323 |           1.6% |    2.291 |
| socks.stp           |         3.263 |        3.174 |           2.7% |    1.149 |
| turbine.stp         |         8.597 |        8.704 |          -1.2% |    2.866 |
| unterlaf.stp        |         4.104 |        4.044 |           1.4% |    0.718 |

The sum of these seven medians decreases from **58.365 s to 56.261 s (3.6% less time)**. Jack improves by 16.3%. Turbine measures 1.2% slower; the results JSON and raw timing rows retain every sample and range. No broad substantial improvement is claimed for the other classic models.

One costly representative from each additional requested gallery was selected from the observed default audit import times:

| Gallery / model                                | Before JS (s) | After JS (s) | Time reduction | WASM (s) |
| ---------------------------------------------- | ------------: | -----------: | -------------: | -------: |
| B1                           |         0.290 |        0.289 |           0.1% |    0.103 |
| S5                          |         1.052 |        1.022 |           2.9% |    0.203 |
| M8                          |         3.193 |        3.041 |           4.8% |    0.627 |
| NIST AP203 geometry: nist_ctc_02_asme1_rc.stp  |         3.678 |        3.627 |           1.4% |    1.046 |
| NIST AP203 PMI: nist_ctc_02_asme1_ap203.stp    |         3.349 |        3.278 |           2.1% |    1.174 |
| NIST AP242 PMI: nist_ftc_10_asme1_ap242-e2.stp |         3.945 |        3.876 |           1.7% |    0.828 |

M8 improves by 4.8%; changes on the other expanded representatives are small. These are representative-model measurements, not whole-gallery loading times.

## Remaining gap

**The WASM-speed target is not reached.** JS remains 2.76–5.63 times the WASM import time on the 13 measured models. The five reference warnings and 64 original-gallery raw numeric differences remain. This patch preserves rendering and output while removing work; it does not resolve those earlier numeric discrepancies.

The final Jack CPU profile still places garbage collection, circle selection/binding, cavity decisions, live triangulation export and deflection-control work among the main costs. Reference Delaunay vertex insertion ownership removes redundant graph cloning, but further improvements require addressing those remaining algorithms and allocations with reference comparison. The profile is retained separately from the timing samples.

## Evidence

The adjacent [results JSON](evidence/README.md#2026-10-24-mesh-control-allocation-performance-results-json) contains all final comparisons, medians, ranges, reference/fixture hashes and verification counters. Detailed evidence is under `output/compare-performance-20261024-current/verification-v2/`; the initial fully verified allocation pass is under the neighboring `verification/` directory.

The portable archive is [the archived run](evidence/README.md#2026-10-24-mesh-control-allocation-performance); its neighboring JSON index records archive/member SHA-256 hashes. It includes frozen before/after sources, regression tests, complete reference reports, source/baseline logs, all timing rows and inspected screenshots. No reference production algorithm, distribution binary or comparison-page setting was changed. No publication or commit was performed.
