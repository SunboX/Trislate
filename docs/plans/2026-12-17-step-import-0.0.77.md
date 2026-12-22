# STEP import performance in 0.0.77

The goal is unchanged: SRC should import at least as fast as the shipped WASM build in Chrome, with identical public results except where WASM is demonstrably wrong. The tools and the workflow are described in [performance-tooling.md](../performance-tooling.md), the previous round in [the 0.0.76 notes](2026-12-10-step-import-0.0.76.md).

## Output parity

The historical digest comparison reported `compared 699, differing 0` against the baseline at that revision (233 gallery models, three parameter sets). Of the 233 models, 228 matched WASM exactly. `filler`, `piston`, `socks`, `st203-bapl` and `tork` keep the source-correct output.

A second check covered the [historical STEP inputs](evidence/README.md#archived-recovery-inputs) (2,791 files, 8,373 file and parameter combinations). Compared with 0.0.76, 58 combinations changed, because rules without a reference basis were removed:

- 24 now match WASM exactly, and no exact match was lost.
- 34 differ from WASM before and after. In `Gs050`, `Gs174`, `Gs195`, `Tfa095`, `Tfa224`, `Tfa241` and `Tfa243`, faces that were drawn wrongly are now empty although WASM draws them or throws. The curved-face rework described below addresses most of them.
- Three combinations time out or exit, in 0.0.76 as well.

## What changed in SRC

- **Dead code.** 83 modules without a production caller were removed, 28 were added. `src` shrank from about 182,000 to 167,000 lines and the bundle from 4.0 to 1.9 MB.
- **STEP reading.** The reader publishes linked entities once and keeps rows of coordinates and knots as they are.
- **Wire healing.** Repeated wire repairs, vertex tolerances and orientation checks are shared when all their inputs are equal. `WirePcurveSnapshot` replaces a text key.
- **Projection, edges and Delaunay.** Ellipse projections, projected line samples, circle selection and same-parameter measurements reuse prepared state.
- **Numbers stay unboxed.** `toSorted` returns arrays of references even for numbers. Once an indexed read in a shared helper has seen both storage kinds, Chrome converts every plain number array that reaches it, and all later imports in the same worker pay for it. `runtime/numeric-order.mjs` and `runtime/number-rows.mjs` avoid that. M5, M9 and mohne converted 38,000 to 96,000 arrays per import before, and none now.

## Timings

Warm imports of all 233 gallery models in headless Chrome 158 on 2026-12-17: one worker per engine that imports all models in order, the second and third import of each model count. Sums of the medians in ms.

| Folder | 0.0.76 | 0.0.77 | WASM | 0.0.77 / WASM | Faster than WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 4554 | 3527 | 5257 | 0.67 | 32 of 34 |
| steptools-ap203 | 14513 | 10652 | 13161 | 0.81 | 46 of 54 |
| Retired group B | 796 | 523 | 665 | 0.79 | 68 of 74 |
| Retired group S | 631 | 480 | 616 | 0.78 | 30 of 30 |
| Retired group M | 844 | 642 | 701 | 0.92 | 7 of 9 |
| nist-pmi-ap203-geometry-only | 2322 | 1669 | 1881 | 0.89 | 8 of 11 |
| nist-pmi-ap203-with-pmi | 1298 | 934 | 1466 | 0.64 | 5 of 5 |
| nist-pmi-ap242-with-pmi | 4079 | 2990 | 5257 | 0.57 | 16 of 16 |
| **Total** | 29038 | 21418 | 29004 | **0.74** | 212 of 233 |

The largest remaining gaps are `tork` (1.76) and `piston` (1.61), where WASM drops 219 of 529 and 28 of 66 faces, then B15 (1.37), `filler` (1.29) and M9 (1.25).

First import in the browser (one round):

| Folder | SRC ms | WASM ms | Ratio | Exactly equal |
| --- | ---: | ---: | ---: | ---: |
| pcb-components | 5412.6 | 6065.8 | 0.89 | 34/34 |
| steptools-ap203 | 13814.0 | 14262.6 | 0.97 | 49/54 |
| Retired group B | 1210.2 | 978.1 | 1.24 | 74/74 |
| Retired group S | 1193.2 | 907.5 | 1.31 | 30/30 |
| Retired group M | 1345.6 | 964.1 | 1.40 | 9/9 |
| nist-pmi-ap203-geometry-only | 2759.5 | 2306.0 | 1.20 | 11/11 |
| nist-pmi-ap203-with-pmi | 1758.6 | 1837.5 | 0.96 | 5/5 |
| nist-pmi-ap242-with-pmi | 4461.9 | 5834.9 | 0.76 | 16/16 |
| TOTAL | 31955.6 | 33156.5 | 0.96 | 228/233 |

## Final checks

- `npm run perf:digest`: `compared 699, differing 0`.
- Full test suite at concurrency 5: 6750 tests, 6733 passed, 13 skipped, 3 todo. The one failure was the file length check, which needs a Git repository and passes in the checkout.
- All eight gallery pages load; 228 of 233 models are exactly equal.

## How to measure

- **Chrome decides, not Node.** Several steps that won in Node lost in Chrome.
- **Use the baseline twice.** Interleave the engines and list the baseline a second time as a control. A gain inside the spread of the two baselines is no gain.
- **Measure isolated and in sequence.** The speed of a model depends on what the worker imported before. `nasty_cheese` took 648 ms in a fresh worker and 741 ms after `jack_in_the_box`. A step has to win in one of the two measurements and must not lose in the other.
- **Check that every import succeeded.** A failed import looks like a very fast one.

## Rejected

- Removing the healing path and unread vertex tolerances from the inputs of repeated wire repairs: −2 to −3% alone, but slower in sequence over `steptools-ap203` in all three runs.
- One translated curve per curve and offset: +10% on `nasty_cheese`.
- Healing a donor wire as a separate operation: −7 to −10% in Node, +4.5 to +6.4% in Chrome.
- Compile hints (`//# allFunctionsCalledOnLoad`): they only move compile time into module load.

## Not included: curved faces with holes

A rework of curved faces exists as patches. It replaces the remaining ring and strip rules without a reference basis with the reference face repair, shell assembly and meshing steps. In the second check it made 73 more combinations match WASM and lost three (`Tfa242`). It is not part of 0.0.77, because it breaks four tests (three in `mesh/circular-torus-pcurve.test.mjs` and "line trims with singular toroidal projection" in the archived line-trim tests (`aa341edd92a0:test/src/compat/analytic-line-trim-reference-parity.test.mjs`)).

A follow-up fixes those four tests, but it has not been through the full suite, imports `Tfa221` in 74 s instead of 18 ms, and loses faces in `Gp116` and `Tfa220`.

A newer state of the rework is described in [the 0.0.78 notes](2026-12-17-step-import-0.0.78.md). The patches are in the ignored folder `build/pending-after-0.0.77/`. They apply in order with `patch -p1 -E`: `1-curved-faces` on 0.0.77, then one of the others on top.

- `2-curved-repairs`: the follow-up above.
- `3-revolved-faces`: surfaces of revolution, unfinished and not reviewed.
- `4-edge-reuse` and `5-import-history`: two unfinished speed experiments, not reviewed.

## Next steps

1. Finish the curved-face rework: the running time of `Tfa221`, the lost faces in `Gp116` and `Tfa220`, then the full suite.
2. Discretize each edge once. On the medium models, edges and model build take 475 ms against 67 ms in reference code, while reading, healing and triangulation are about level.
3. Find out why `jack_in_the_box` slows down later imports in the same worker.
