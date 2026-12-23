# STEP imports in 0.0.94

The [AP203 comparison page](http://127.0.0.1:8080/examples/compare/?folder=steptools-ap203) runs
54 imports per engine. Each column has a pool of workers. A single card reports one worker's
import time while the other workers are active. A fresh-worker benchmark measures a different
workload, with each model starting in its own worker and the two engines taking turns.

The 0.0.94 column finished in **5.84 s** in the balanced comparison, close to the December 19
build at **5.89 s** and down from **6.03 s** for 0.0.93. WASM finished in **5.37 s** alongside
0.0.94. Trislate matched or beat WASM on 22 of 54 gallery cards and on 44 of 54 warm isolated imports.

## What changed

The elementary function rewrite in `a53892af` returned a new record containing the quadrant and two parts
of the residual for every angle. Sampling a curve or surface repeatedly paid that cost even when the
angle already lay in the central octant.

[Trigonometry](../../src/brep/surfaces/analytic/numeric/elementary-functions.mjs) now evaluates that octant
directly. For ordinary angles the reducer returns the signed quarter-turn count and writes the two
residuals into private binary64 storage. The caller reads both before writing to a caller-owned array.
Angles close to an axis keep the extra cancellation checks, and very large angles still use fixed-point
reduction. The tangent correction evaluates its two polynomials in the same order with the loop unrolled.
The [coefficients and rounding rules](../numerical-compatibility.md) are unchanged.

In Chrome DevTools CPU profiles, the self time of `sinCosInto` and the angle reduction helpers fell
from 260 ms to 111 ms across two imports each of seven AP203 models. These profiles used unminified
bundles, a 200 µs sampling interval and no warm-up. The inputs were `rear`, `tork`, `unterlaf`,
`jack_in_the_box`, `1797609in`, `nasty_cheese` and `bull`. Profiling and timing ran separately.

[StepEdgeGeometry](../../src/brep/topology/wires/edge-curves.mjs) now resolves the curve kind and
orientation once per occurrence. Only wrapped curves need a set for cycle detection. Direct curves
skip the search for associated pcurves. Each occurrence still owns its endpoints and any exact parameter
limits, as checked by the [edge tests](../../test/src/brep/edge-curve-occurrences.test.mjs).
With the supporting geometry already cached, constructing descriptors for 13,973 mixed edges took
535 ns per edge in Node, down from 618 ns over six paired samples. This measures the descriptor step alone.
Adding the edge change to the angle change reduced the sum of warm import medians from 1,606.0 ms to
1,540.8 ms in a focused five-round Chrome check on `teampart`, `moon_buggy`, `nasty_cheese`, `piston`,
`4pinplug` and `angle1`. Each round used one warm-up and two timed imports per model.

## Concurrent gallery loads

Headless Chrome 159.0.8154.113 loaded the same 54 files at 1280 × 900 with saved results disabled.
Both columns used the same worker limits and import parameters throughout. The models, WASM loader
and WASM binary matched the December 19 comparison byte for byte. Each card excludes engine loading
and includes any compilation during the import. The last card time includes startup, queueing,
transfer and viewer setup. It does not measure GPU completion. Individual import times overlap.

For the main comparison, the gallery and worker code stayed fixed while the Trislate distribution
changed. Each navigation used a new browser session. The three builds ran once in each possible order,
giving 18 navigations after the test suites finished. Each column time is a median over six navigations.
The last column compares the individual card medians with WASM in the same six sessions.

| Trislate build | Last Trislate card, ms | Range, ms | Last WASM card, ms | Trislate at least as fast as WASM |
| --- | ---: | ---: | ---: | ---: |
| 0.0.84, December 19 | 5,892.6 | 5,711–5,956 | 5,423.0 | 21 of 54 |
| 0.0.93 | 6,028.0 | 5,807–6,076 | 5,348.4 | 19 of 54 |
| 0.0.94 | 5,835.1 | 5,653–6,383 | 5,372.4 | 22 of 54 |

Relative to 0.0.93, 35 Trislate card medians fell, one was unchanged and 18 rose. The sum of
the medians fell from 18,984 ms to 18,640 ms. The December 19 build took 18,478 ms and WASM
alongside 0.0.94 took 16,235 ms. The 3.2% reduction in column time was within the spread of
individual loads. A separate check on the running server at port 8080 loaded all 108 cards
in 6.93 s, with the WASM column ready at 6.54 s.

Background workloads varied. In five alternating pairs, the angle change alone moved the Trislate
column's median completion time from 5.49 s to 5.17 s. The unchanged WASM column moved from 5.62 s to
5.41 s. In a second five-pair run of 0.0.93 against both changes together, Trislate went from
5.21 s to 5.63 s and WASM went from 5.46 s to 5.82 s. The final Trislate bundle finished before WASM
on all five loads. These timings do not establish a consistent change in total page time.

The [December 19 result of 44 out of 54](2026-12-19-step-import-0.0.83.md) counted engine loading and the
first import on a fresh worker for every model. Running 0.0.84 (`8498868c`) on the concurrent page on December 22
gave 23 of 54 over three navigations in one browser session. That separate control took 5.14 s.
Individual card timings depend on which worker has already processed similar geometry and which
other imports are active. To check a single model on the page, use **Compare import timings**.
That check warms up both engines twice and alternates seven measured imports per engine.

## Sequential imports

The [browser benchmarks](../browser-benchmarking.md) ran one engine at a time in three rounds,
reversing engine order between rounds. Test suites were running in the background. Each time below
is the sum of 54 per-file medians. A match counts as a win in the last two columns.

| Phase | 0.0.93, ms | 0.0.94, ms | WASM, ms | 0.0.93 wins | 0.0.94 wins |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fresh worker, load plus first import | 20,931.0 | 21,118.6 | 24,440.4 | 42 | 40 |
| First import alone | 19,081.8 | 19,154.0 | 22,655.6 | 44 | 44 |
| Immediate second import | 13,102.0 | 12,677.2 | 15,746.1 | 46 | 45 |
| Warm import in a reused worker | 12,746.4 | 12,331.2 | 14,711.1 | 37 | 44 |

The fresh-worker benchmark created one worker per file and engine. It recorded load plus first import
as a single sample before taking the median. Trislate 0.0.94 took 13.6% less total time than WASM
including startup and 0.9% more than 0.0.93. Repeating the import in that worker took 3.2% less
time than 0.0.93. The largest cold gap in WASM's favour was on `tork.stp` at 1,494.5 ms versus
995.7 ms. The two engines produced different geometry there.

The warm benchmark reused one worker per engine for the entire folder in each round. Each model
had one warm-up import immediately before its timed call. Trislate improved on 41 of 54 files
relative to 0.0.93. The sum fell by 3.3% relative to 0.0.93 and was 16.2% below WASM. The biggest
improvements were on `jack_in_the_box.stp`, `rear.stp` and `moon_buggy.stp`.

### Follow-up without the test suites

Three files with identical geometry had cold times more than 10% above WASM. A six-round check
repeated them and four other inputs with increased cold times. This used new workers and the
same measurement of engine load plus first import. The table keeps these samples separate from
the full-folder results above.

| Model | 0.0.84, ms | 0.0.93, ms | 0.0.94, ms | WASM, ms |
| --- | ---: | ---: | ---: | ---: |
| `53711_74563f01_na` | 184.1 | 183.6 | 182.0 | 181.6 |
| `bull` | 236.9 | 229.4 | 230.1 | 208.8 |
| `ph4m3-st` | 310.8 | 310.6 | 313.0 | 264.5 |
| `1797609in` | 247.6 | 251.4 | 251.3 | 271.7 |
| `bernetl` | 148.1 | 152.9 | 151.7 | 260.6 |
| `boeing_part` | 184.9 | 192.2 | 187.1 | 241.8 |
| `monster4` | 283.0 | 279.9 | 273.8 | 359.2 |
| Sum | 1,595.4 | 1,600.0 | 1,589.0 | 1,788.2 |

The larger gaps on `bull` and `ph4m3-st` were already present in 0.0.84. The 46.5 ms gap
on `53711_74563f01_na` narrowed to 0.4 ms. Engine loading alone took 205.5 ms in 0.0.94
and 144.6 ms in WASM across the seven models.

A separate four-round warm check of `tork`, `unterlaf`, `turbine` and `nasty_cheese` gave sums
of 3,019.9 ms for 0.0.84, 2,992.2 ms for 0.0.93 and 2,986.5 ms for 0.0.94. The large warm
slowdowns on `tork` and `unterlaf` during the full-suite run did not repeat at that scale.
Relative to 0.0.93, `tork` took 18.5 ms longer and `unterlaf` took 11.4 ms less.

The running comparison page also completed **Compare import timings** for four models.
The seven-run warm medians below use the page's own workers on port 8080.

| Model | 0.0.94, ms | WASM, ms |
| --- | ---: | ---: |
| `moon_buggy` | 282.8 | 312.0 |
| `bull` | 68.8 | 76.1 |
| `unterlaf` | 367.7 | 355.8 |
| `turbine` | 639.6 | 1,500.9 |

## Correctness

- The [rounding regressions](../../test/src/mesh/trigonometry-rounding.test.mjs) cover both sides of
  the octant boundaries and a nested reduction triggered by the first write to the output array.
- A deterministic comparison against 0.0.93 matched all 1,514,002 scalar results for 216,286 angles
  using `Object.is`, including signed zeros and non-finite inputs.
- All 57,866 edge descriptions checked in both traversal directions and with the available parent
  surfaces matched 0.0.93, including key order and 1,976 face-specific pcurves.
- All 144 generated STEP results matched the [stored digests](../../tools/perf/reference-digests.json).
  All 699 archived results matched 0.0.84 across 233 models and three parameter sets. These digests
  cover the complete public result, including positions, normals, connectivity and hierarchy.
- All 108 cards loaded. The same 49 pairs matched WASM exactly. The five
  [previously documented differences](../performance-tooling.md#exact-output-across-the-gallery) remain.
