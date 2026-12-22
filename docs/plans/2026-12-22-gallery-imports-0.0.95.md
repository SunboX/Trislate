# Gallery imports in 0.0.95

The [comparison page](http://127.0.0.1:8080/examples/compare/) loads each folder with two engines at once. Every card shows
**Import on this load**, the time of a single `ReadFile` call inside a worker. Trislate 0.0.95 matches or beats WASM on
**184 of 338 models** (54%). Version 0.0.94 did so on 150 (44%) in the same session. The imported geometry is identical in both versions.

VRML files made the largest step. Trislate now wins on 54 of 55. For STEP, IGES and BREP files the count rose from 114 to 130 of 283 (46%).
WASM is still faster on the other 153, and two thirds of those are small models that take it less than 50 ms.

## Results by folder

The two version columns count the models on which Trislate took no longer than the WASM importer on the same page. The times are sums of the medians per model.

| Folder | 0.0.94 | 0.0.95 | Trislate 0.0.95, ms | WASM, ms | Ratio |
| --- | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 20 of 34 | 21 of 34 | 6117 | 6885 | 0.89 |
| steptools-ap203 | 24 of 54 | 28 of 54 | 15988 | 16796 | 0.95 |
| mambo-basic | 27 of 74 | 33 of 74 | 1595 | 1242 | 1.28 |
| mambo-simple | 11 of 30 | 12 of 30 | 1453 | 1146 | 1.27 |
| mambo-medium | 2 of 9 | 2 of 9 | 1656 | 1206 | 1.37 |
| nist-pmi-ap203-geometry-only | 3 of 11 | 4 of 11 | 3441 | 2838 | 1.21 |
| nist-pmi-ap203-with-pmi | 2 of 5 | 2 of 5 | 1960 | 2142 | 0.91 |
| nist-pmi-ap242-with-pmi | 10 of 16 | 11 of 16 | 5295 | 6641 | 0.80 |
| step-scenes | 15 of 48 | 17 of 48 | 944 | 767 | 1.23 |
| pcb-components-wrl | 24 of 36 | 36 of 36 | 68 | 256 | 0.27 |
| vrml-scenes | 12 of 19 | 18 of 19 | 34 | 90 | 0.38 |
| cax-if-brep | 0 of 1 | 0 of 1 | 118 | 49 | 2.40 |
| cube-10x10mm | 0 of 1 | 0 of 1 | 68 | 56 | 1.21 |
| **All** | **150 of 338** | **184 of 338** | 38736 | 40113 | 0.97 |

The measurement used headless Chrome 159 on an Apple M3 Max. Each of five rounds opened all 13 folders with both versions, and every
page load started a new browser with saved results disabled. The order of the versions changed from round to round. Other programs
kept at least seven of the 16 cores busy, which affects both columns of a page. The five rounds gave 171 to 188 wins each for 0.0.95 and 140 to 154 for 0.0.94.
The [medians per model](evidence/2026-12-22-095-gallery-cards.csv) are stored next to this report.

The gallery bench of the lab (`npm run bench:gallery -- --folders … --rounds 3`) counted 159 wins among the 302 models outside of `pcb-components-wrl`.
The table above has 148 for the same folders, so single sessions differ by a few percent. The bench cannot open `pcb-components-wrl`, because it stops at a failed import.

The table covers every model that both engines import. It omits two groups:

- About 2,590 files in the `dodgy-step-*` folders are damaged on purpose. Many of them fail or give an empty result, so their times do not compare imports.
- Nine files in `pcb-components-wrl` fail in the WASM importer.

## What changed

Counting processor instructions separates the two parts of the change. A fresh Node process imported a quarter of each folder, once per model.
The numbers are relative to 0.0.94.

| Folder | Bundle only | Source only | Both |
| --- | ---: | ---: | ---: |
| pcb-components | −2.1% | −2.3% | −4.5% |
| steptools-ap203 | −2.3% | −3.2% | −4.2% |
| mambo-basic | −4.7% | −3.3% | −5.7% |
| mambo-simple | −5.2% | −4.1% | −8.1% |
| nist-pmi-ap242-with-pmi | −2.4% | −3.3% | −5.5% |
| step-scenes | −4.1% | −1.3% | −5.0% |

### Bundle

Each worker compiles the importer again and runs most of it without optimization. The [cold-start plugin](../source-layout.md#bundle) rewrites
the modules during the build so that this phase needs less work. Calls of static methods go directly to a function, loops and array patterns
read arrays by index, callbacks are compiled together with the function around them, and built-in functions such as `Math.abs` are bound to variables.
All modules now live in one file, because unoptimized code reads variables of another file more slowly.

The source in `src/` is not affected by these transformations. The compressed bundle has the same size as before (646 KB). A mesh worker
now also loads the code that only the main importer needs, which adds 84 KB to its download.

### VRML reader

The former tokenizer put every token together as a string, one character at a time. The parser copied these strings into a new list for
every nested node and then converted the numbers.
The new [tokenizer](../../src/vrml/tokens.mjs) reads numbers directly from the bytes of the file and stores all tokens in typed arrays.
The [parser](../../src/vrml/parser.mjs) works on ranges of these arrays. In a fresh Node process, importing
`pcb-components-wrl` took 117 ms instead of 671 ms and `vrml-scenes` 12 ms instead of 124 ms.

A coordinate index written as `-0` is now returned as 0. This is the only intended difference, and it does not occur in the gallery.

### Checks without an effect

Four steps of the STEP import computed something that could not change the result, or computed it several times.

- **Neighbouring edges.** The planar wire repair intersects neighbouring pcurves. Nearly all of them only touch at their shared vertex.
  [`SharedVertexSeparation`](../../src/brep/planar/healing/shared-vertex-separation.mjs) looks for a line through the vertex that separates the two curves.
  It avoids 63 to 90% of these intersections, depending on the folder.
- **Line notches.** Two lines can form a notch only when the second one runs back along the first. The [notch repair](../../src/brep/planar/healing/line-notches.mjs)
  compares their 3D directions before it transfers the wires of a face.
- **Circles on cylinders and cones.** The pcurve of a coaxial circle adds no points to the edge while the sagitta between two points stays below the permitted deflection.
  [`CoaxialCircleStations`](../../src/mesh/sampler/pcurves/coaxial-circle-stations.mjs) answers this for 81% of the passes without evaluating the pcurve.
- **Repair precision.** The mesher creates one record per edge of a face and measured the shortest edge of the face for each of them.
  The records now [share one measurement](../../src/mesh/sampler/wires/face-topology-repair-precision.mjs).

A shortcut only applies when its proof succeeds. In every other case the complete computation runs as before.

## Where WASM is ahead

The following table covers the 283 STEP, IGES and BREP models, grouped by the time that WASM needs.

| WASM import | Trislate at least as fast | Trislate, ms | WASM, ms |
| --- | ---: | ---: | ---: |
| Below 10 ms | 28 of 54 | 523 | 368 |
| 10 to 20 ms | 23 of 61 | 1182 | 850 |
| 20 to 50 ms | 23 of 60 | 2610 | 2003 |
| 50 to 100 ms | 13 of 28 | 2313 | 1987 |
| 100 to 300 ms | 23 of 43 | 7873 | 7713 |
| 300 ms or more | 20 of 37 | 24133 | 26848 |

The page starts with the largest file of a folder. The two largest files of each of these folders add up to 11.1 s in Trislate and 12.1 s in WASM.
Trislate falls behind on the smaller files that follow. Each of them uses functions that the worker has run only a few times before.
In the [0.0.94 measurements](2026-12-22-step-import-0.0.94.md#sequential-imports) an immediate second import of the 54 AP203 models took
34% less time than the first. The remaining work is spread over hundreds of functions, and no single one stands out in the profiles.

Of the 153 models on which WASM is faster, 19 are within 10% and 44 within 25%. With 5% shorter times Trislate would reach half of the 283 models.
The largest gaps are on `tork` (1424 and 799 ms), `nist_ftc_06_asme1_rd` (357 and 165 ms), `M5` (277 and 113 ms) and `bull` (195 and 96 ms).

`tork`, `piston` and `filler` are not like-for-like comparisons. The WASM importer [omits faces](../performance-tooling.md#exact-output-across-the-gallery) of these models that Trislate has to mesh.

## Correctness

- A comparison with 0.0.94 covered all 2,937 gallery files including the damaged ones, each with three parameter sets. Of 8,811 imports 8,810 finished in both versions,
  and all of them returned identical results down to the sign of zero. The remaining one, `dodgy-step-12-2b-nurbs/Gn096.stp` with an absolute deflection of 0.5 inches,
  exceeds the limit of 120 seconds in both versions. This damaged file has a control point at 1E308, and the sampling of its curve never advances.
  The WASM importer does not finish with these settings either.
- `npm test` passes all 6,384 tests, and the lab passes its 174.
- All 144 [stored digests](../../tools/perf/reference-digests.json) match.
- The shortcuts were also checked from the inside on the gallery. The circle test skipped 122,350 passes, and none of them would have added a point. All 94,619 shared precision values equal a separate measurement.
  None of the 12,889 skipped intersections had a crossing outside the permitted distance.
- The new tests compare each shortcut with the complete computation on random input near its limits. The [bundle tests](../../test/src/tools/bundle-cold-start.test.mjs) run the original and the rewritten code side by side.
- On the page, 277 of the 283 STEP, IGES and BREP pairs match WASM exactly, the same as before.
- No model file was changed.

## Experiments without a benefit

| Experiment | Result |
| --- | --- |
| Hand-written index loops in `src/` | 0.7 to 0.9% fewer instructions. The build now does this for all loops. |
| Array callbacks such as `map` rewritten as loops | 4.5% slower in Chrome on `mambo-basic` |
| Removing diagnostic code from the bundle | Below 1% of the time |
| Fewer progress messages | At most 0.1 ms per model |
| Shorter cache lifetimes | No measurable gain |
| Compiled code from the browser cache | Not available, because the page is served without caching |

A hidden warm-up before the first import, more workers for one engine and WebAssembly inside of Trislate would change the numbers too.
They were not used, because the page is meant to compare the two importers under equal conditions.
