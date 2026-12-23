# First imports in 1.2.2

Version 1.2.2 needs 6% fewer processor cycles than 1.2.1 to read the STEP models of the lab for the first time, and 9% fewer
for the NIST models in AP242. In Chrome, all 302 models take 33.8 s instead of 34.9 s, which is 1% more than the WASM importer needs.
Every tested import gives the same result.

## Processor cycles

Each model was imported once in new Node.js 24 processes. The table adds up the medians of three runs in millions of cycles.

| Folder | 1.2.1 | 1.2.2 | Change |
| --- | ---: | ---: | ---: |
| pcb-components | 27,960 | 26,947 | −3.6% |
| steptools-ap203 | 72,598 | 67,746 | −6.7% |
| mambo-basic | 7,071 | 6,841 | −3.3% |
| mambo-simple | 6,611 | 6,277 | −5.1% |
| mambo-medium | 7,308 | 6,937 | −5.1% |
| nist-pmi-ap203-geometry-only | 16,559 | 15,391 | −7.1% |
| nist-pmi-ap203-with-pmi | 10,550 | 9,972 | −5.5% |
| nist-pmi-ap242-with-pmi | 25,560 | 23,361 | −8.6% |
| step-scenes | 4,304 | 4,207 | −2.3% |
| **All** | 178,522 | 167,680 | −6.1% |

## Gallery

The comparison page of the lab imports every model with both engines at the same time. The table adds up what its cards show as
**Import on this load**, in milliseconds.

| Folder | Models | 1.2.1 | 1.2.2 | WASM | 1.2.1 / WASM | 1.2.2 / WASM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 34 | 5471 | 5310 | 5881 | 0.93 | 0.90 |
| steptools-ap203 | 54 | 15082 | 14956 | 15113 | 1.01 | 0.98 |
| mambo-basic | 74 | 1310 | 1276 | 804 | 1.64 | 1.58 |
| mambo-simple | 30 | 1154 | 1111 | 716 | 1.61 | 1.55 |
| mambo-medium | 9 | 1351 | 1300 | 788 | 1.72 | 1.65 |
| nist-pmi-ap203-geometry-only | 11 | 2974 | 2790 | 2151 | 1.39 | 1.29 |
| nist-pmi-ap203-with-pmi | 5 | 1794 | 1643 | 1594 | 1.12 | 1.04 |
| nist-pmi-ap242-with-pmi | 16 | 4941 | 4660 | 5881 | 0.84 | 0.79 |
| step-scenes | 48 | 682 | 684 | 419 | 1.62 | 1.64 |
| vrml-scenes | 19 | 30 | 30 | 93 | 0.32 | 0.32 |
| cax-if-brep | 1 | 85 | 60 | 21 | 3.91 | 2.86 |
| cube-10x10mm | 1 | 39 | 29 | 18 | 2.16 | 1.57 |
| **All** | 302 | 34913 | 33849 | 33480 | 1.05 | 1.01 |

Trislate takes no longer than WASM for 127 of the 302 models. With 1.2.1 it was 118. The browser was headless Chrome 159 on an Apple M3 Max.
Three browsers per version opened every folder four times, alternating between the versions. Other programs were running at the same
time, so each ratio compares a version with the WASM importer beside it on the same page. The [values of all
models](evidence/2026-12-23-122-gallery-cards.csv) are next to this report.

## What changed

The steps below decide from the exact curves of a face what used to need sampled points, or keep a result that used to be calculated again.
The counts come from all STEP, IGES and BREP models of the lab.

### The check of a mesh reads the polygons of the mesher

After a curved face has been meshed, the [boundary check](../../src/mesh/sampler/general/boundary-check.mjs) compares the open sides of the mesh with the
wires of the face. Some meshing steps work with their own copy of the settings, and the check then sampled their edges again.
The [polygons](../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs) of these steps now count for the
whole face. Of 63,880 polygons, the check samples 4,727 instead of 22,916.

### Planar faces that cannot have a crossing

Before the first face is meshed, the importer looks for crossings between the edge polygons of planar faces and refines the edges where it
finds one. This took the polygons of all connected faces. Now a [proof](../../src/mesh/sampler/triangulation/mesh-face-checker.mjs)
looks at the lines and circles first. When they keep a distance that is larger than any displacement of a polygon node, no polygon within
the deflections can have a crossing. The proof succeeds for 13,730 of 15,518 planar faces. In 1,462 of 2,038 groups of connected faces it
covers every face, and the group needs no polygons at all.

### Curved faces inside the box of a shape

The size of a shape sets the accuracy of its mesh. The exact box of a curved face follows from its repaired parameter curves, which are expensive.
The [bounds of a shape](../../src/mesh/bounds/working.mjs) now begin with the faces that reach furthest. A curved face whose simple
box lies inside the box of the others is left out. This applies to 8,018 of 19,988 faces on cylinders, cones, spheres, tori and splines.

### One outline for all edges of a cylinder or cone

The mesher refines the circles of cylinders and cones with their parameter curves, which depend on each other along the outline. An
outline with a stored parameter curve or an edge of a divided cylinder was projected again for every single edge, and so was the outline of a
cylinder with a spline. The [outline](../../src/mesh/sampler/pcurves/owner-pcurves.mjs) is now kept until one of its inputs changes. The
number of projections falls from 4,157 to 1,581.

### Evenly parameterized splines

A spline whose parameter runs much faster in one place than in another needs a special projection onto cylinders and cones. The importer
found such splines by measuring them at many points. For most splines the [control
points](../../src/brep/surfaces/bspline/curves/curve-cache-evaluation.mjs) already rule it out. It now measures 493 curves instead of 2,276.

### BREP and IGES files

The importer converts each curve and surface of a file into its own description. For STEP files, all steps of an import shared these
descriptions. For [BREP and IGES files](../../src/brep/exchange/reader.mjs) every step made new ones, and nothing that was
calculated for a curve could be found again. Both formats now share them too. This is the main reason why `as1_pe_203.brep` takes
60 ms instead of 85 ms and the IGES cube 29 ms instead of 39 ms.

## Two details

- The mesher for trimmed spline surfaces refines edges with limits of its own. For 16 of the 59,153 polygons that the boundary check now
  takes over, a new sampling would have another number of points. The mesh ends at the kept polygon, so the check now sees the real border.
  It comes to the same result as before for all 11 faces with such an edge.
- A band between two circles of a sphere has no exact box. In 1.2.1, a single face of this kind made the importer estimate the box of the
  whole shape. When the band lies inside the box of the other faces, 1.2.2 keeps the exact one. None of the tested models has such a shape.

## Where WASM is still faster

The first import of a process is the slowest for JavaScript. The engine has to compile each function, observe its types and optimize it, and
compiled WebAssembly skips most of this. The difference is visible when the 161 models of `mambo-basic`, `mambo-simple`, `mambo-medium` and
`step-scenes` are imported several times in the same Node.js 22 processes. The table shows medians of three runs in millions of cycles.

| Pass | 1.2.1 | 1.2.2 | WASM | 1.2.1 / WASM | 1.2.2 / WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 34,298 | 32,923 | 22,861 | 1.50 | 1.44 |
| 2 | 17,431 | 16,479 | 17,339 | 1.01 | 0.95 |
| 3 | 15,446 | 14,983 | 17,052 | 0.91 | 0.88 |
| 4 | 14,540 | 13,872 | 16,933 | 0.86 | 0.82 |

From the second pass on, Trislate is faster than WASM. A gallery page starts several workers that import each model once, so it mostly
shows the first pass. An application should keep one worker for all of its files.

## Checks

- All 8,877 imports of the lab models give the same result as in 1.2.1, down to the sign of zero. 1,107 of them use intact files and 7,770
  use files that are damaged on purpose. Each of the 2,959 files was read with three parameter sets.
- `npm test` passes all 6,927 tests, and the 144 [stored digests](../../tools/perf/reference-digests.json) match.
- The new tests compare the shortcuts with the complete calculation on random faces and shapes and on whole imports. Deliberate errors in the
  source made sure that the tests notice a shortcut that goes too far.
- In the gallery, the same 275 of the 302 models are equal to WASM as with 1.2.1. The page gives no verdict for the 19 VRML scenes, because
  these files have no CAD faces. The other eight models differ in the same way with both versions: five are known defects of the WASM import,
  two differ in a color and one only in the order of the fields.
- The demo pages and the examples were opened in Chrome with the packed modules of 1.2.2.

## Experiments without a benefit

| Experiment | Result |
| --- | --- |
| Keeping the polygon of an edge for the neighboring face | Only 29 of 45,236 repeated samplings had the same settings |
| Sampling a repaired spline outline again only after a change | At most 0.5% of a first import |
| Avoiding compiled code that the engine discards again | About 2% in total, spread over many functions |
| Creating fewer short-lived objects | Garbage collection takes about 10% of a first import, but no single step stands out |
