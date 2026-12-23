# Module loading in 1.2.0

Since version 1.1.0, Trislate runs directly from its source modules, without a bundler or compiler. Every import worker
therefore loads all modules again. In 1.2.0 a worker returns its first model at least 100 ms earlier than in 1.1.1.
Every tested import gives the same result.

With the PCB parts below, Trislate is now 10 to 20 ms behind the WASM importer. With very small models it is
30 to 40 ms behind on later visits and 60 to 110 ms on the first one.

## From starting a worker to its first model

The page starts an import worker, sends it a file at once and waits for the finished geometry. On a later visit the browser
has stored the modules. For the first visit it was told to store nothing. All times are in milliseconds.

| Model | Later visit, 1.1.1 | Later visit, 1.2.0 | Later visit, WASM | First visit, 1.1.1 | First visit, 1.2.0 | First visit, WASM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `box.step`, 5 KB | 169 | 69 | 40 | 286 | 146 | 86 |
| `B4.step`, 6 KB | 208 | 86 | 47 | 311 | 207 | 100 |
| `SOT-23-5.step`, 185 KB | 244 | 108 | 99 | 353 | 200 | 179 |
| `SOIC-8.step`, 303 KB | 269 | 163 | 152 | 366 | 223 | 213 |
| `SOT-23.step`, 453 KB | 456 | 320 | 309 | 555 | 387 | 378 |
| `HTSOP-8…3.2mm.wrl`, 77 KB | 144 | 12 | — | 157 | 11 | — |

The values are medians of seven new workers per engine in headless Chrome 159 on an Apple M3 Max with a local server.
The WASM build of this comparison reads STEP, IGES and BREP. Its numbers include the machine code that Chrome keeps between visits.

## What changed

### Fewer and larger modules

`src/` had 829 files, many of them with a single helper. A STEP import loaded 775 of them. The same code now fills 324 files,
and a STEP import loads 277. This alone shortens the start of a worker from 88 to 45 ms when the files are cached, and
from 223 to 112 ms when they are not. The WASM importer starts in about 20 ms.

Chrome needs about 0.1 ms for every module, even for an empty and cached one. The size of the files matters much less.

The modules were combined by subject and within their directory, not by the order in which they load:

- No file has more than 1,000 lines, and no code was rewritten. Declarations moved together with their JSDoc.
- 75 helpers that only one other module used are now private to their module, and 18 repeated constants exist once.
- Modules that only passed on the exports of others are gone. Every import names the module that defines the value.
- Generated tables and the files with their own license notice stay separate.
- `src/index.mjs`, `src/api/`, `src/browser/` and the mesh worker keep their addresses.

[Size of a module](../source-layout.md#size-of-a-module) describes the rules for new code.

### One reader at a time

The [import worker](../../src/browser/import-worker.mjs) used to load all readers before its first import. It now asks
[`loadReader`](../../src/api/load-reader.mjs) for the reader of the file. A VRML file needs three modules with 48 KB
instead of 791 with 8.4 MB. A worker without a request loads the STEP reader in advance, so an application that starts
its worker early finds everything ready.

A lost connection can therefore hit a worker that is already running. Since 1.2.1 the worker raises its `error` event when it cannot
load a reader, as 1.1.1 did when it started. Chrome 136 and 153 never request the failed module again in the same worker, so with
1.2.0 an outage of 400 ms could make all later STEP files of this worker fail. [Read files in a worker](../importing.md#read-files-in-a-worker)
shows how an application starts a new worker.

Two properties of Chrome matter here:

- It stores the compiled functions of a module shortly after the module has loaded. A waiting file is now imported in the same step,
  so later visits find its functions compiled. Before, they were compiled again in every worker.
- Every call of `import()` follows all imports of the module again, even when everything has been loaded. For the STEP reader
  this takes 2.8 ms, as long as the import of a small model. `loadReader` therefore keeps the readers it has loaded.

### Shared edge polygons

The mesher for curved faces samples the edges of a face in several steps, first to check its wires and then to build its
parameter loops. The [edge sampler](../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs) now keeps the
polygon of an edge until the face is finished. A comparison calculated 127,254 shared polygons a second time, and all of them were identical.
This saves 1.3% of the processor cycles of a first import.

## Gallery

The comparison page of the lab imports every model with both engines at the same time. Twelve folders with 302 models were opened
in three browsers per version, alternating between the versions. The tables show the second time that a browser opened a folder.
All times are medians in milliseconds.

| Folder | Models | First model, 1.1.1 | First model, 1.2.0 | First model, WASM | All models, 1.1.1 | All models, 1.2.0 | All models, WASM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pcb-components | 34 | 416 | 278 | 135 | 2514 | 2155 | 2122 |
| steptools-ap203 | 54 | 365 | 248 | 187 | 4993 | 4616 | 4638 |
| mambo-basic | 74 | 333 | 190 | 190 | 899 | 649 | 518 |
| mambo-simple | 30 | 332 | 183 | 172 | 814 | 570 | 416 |
| mambo-medium | 9 | 333 | 185 | 173 | 847 | 603 | 466 |
| nist-pmi-ap203-geometry-only | 11 | 416 | 283 | 254 | 1364 | 1155 | 895 |
| nist-pmi-ap203-with-pmi | 5 | 444 | 300 | 292 | 1068 | 896 | 748 |
| nist-pmi-ap242-with-pmi | 16 | 383 | 249 | 206 | 1984 | 1710 | 1888 |
| step-scenes | 48 | 298 | 154 | 157 | 686 | 427 | 346 |
| vrml-scenes | 19 | 274 | 57 | 116 | 537 | 89 | 153 |
| cax-if-brep | 1 | 247 | 180 | 122 | 244 | 173 | 115 |
| cube-10x10mm | 1 | 195 | 144 | 113 | 194 | 132 | 106 |

"First model" is the time from opening the page until the first model of an engine is visible. "All models" ends when its last card is
finished. Loading less also relieves the WASM importer, which shares the processor with Trislate on this page.

The time inside the readers has hardly changed, because the geometry code is nearly the same. The table adds up what the cards show as
**Import on this load**, which leaves out the loading of the engine:

| Folder | 1.1.1 | 1.2.0 | WASM | 1.2.0 / WASM |
| --- | ---: | ---: | ---: | ---: |
| pcb-components | 5547 | 5555 | 5897 | 0.94 |
| steptools-ap203 | 15142 | 14833 | 14845 | 1.00 |
| mambo-basic | 1270 | 1321 | 809 | 1.63 |
| mambo-simple | 1126 | 1141 | 715 | 1.60 |
| mambo-medium | 1360 | 1369 | 786 | 1.74 |
| nist-pmi-ap203-geometry-only | 2901 | 2897 | 2101 | 1.38 |
| nist-pmi-ap203-with-pmi | 1726 | 1701 | 1570 | 1.08 |
| nist-pmi-ap242-with-pmi | 4912 | 4825 | 5832 | 0.83 |
| step-scenes | 659 | 668 | 412 | 1.62 |
| vrml-scenes | 32 | 29 | 92 | 0.31 |
| cax-if-brep | 88 | 82 | 21 | 3.96 |
| cube-10x10mm | 39 | 40 | 18 | 2.25 |
| **All** | 34801 | 34461 | 33100 | 1.04 |

Trislate needs as much time as WASM or less for the larger models of `steptools-ap203`, `pcb-components` and
`nist-pmi-ap242-with-pmi`. It needs about 1.6 times as long for folders with small models. The [values of all
models](evidence/2026-12-23-120-gallery-cards.csv) are next to this report.

## Where WASM is still faster

A worker runs new JavaScript slowly at first. The engine has to compile each function, observe its types and optimize it.
Compiled WebAssembly skips most of this. The difference is visible when the 161 models of `mambo-basic`, `mambo-simple`,
`mambo-medium` and `step-scenes` are imported several times in the same Node.js processes:

| Pass | Trislate, million cycles | WASM, million cycles | Ratio |
| --- | ---: | ---: | ---: |
| 1 | 32,676 | 22,086 | 1.48 |
| 2 | 16,396 | 16,906 | 0.97 |
| 3 | 14,480 | 16,695 | 0.87 |
| 4 | 13,626 | 16,551 | 0.82 |

From the second pass on, Trislate is faster than WASM. A gallery page starts several workers that import each model once,
so it mostly shows the first pass. An application should keep one worker for all of its files.

There is no single expensive function left in the first pass. The 75 most expensive ones together take 29% of the time and the first of them takes 0.9%.

## Checks

- All 8,877 imports of the lab models give the same result as in 1.1.1, down to the sign of zero. 1,107 of them use intact files and 7,770
  use files that are damaged on purpose. Each of the 2,959 files was read with three parameter sets.
- `npm test` passes all 6,873 tests, and the 144 [stored digests](../../tools/perf/reference-digests.json) match.
- The new tests check that a worker loads only the reader it needs, keeps it and can repeat a failed request. They also check
  that a polygon is shared only within one face and for the same edge occurrence, surface and settings.
- In the gallery, 275 of the 302 models are equal to WASM. They are the same models with 1.1.1 and with 1.2.0. The page gives no
  verdict for the 19 VRML scenes, because these files have no CAD faces. The other eight models differ in the same way with both
  versions: five are known defects of the WASM import, two differ in a color and one only in the order of the fields.
- The demo pages and the examples were opened in a browser with the new modules.

## Experiments without a benefit

| Experiment | Result |
| --- | --- |
| Naming all modules in the worker, so that the browser finds them without following the imports | The same loading time, because the imports are only eight levels deep |
| Loading the code for each kind of surface when a face needs it | About 12 ms less per worker. Every step of the mesher would have to wait for modules |
| Keeping the results of further calculations with equal arguments | Only 3 to 5% of the work repeats, spread over dozens of functions |
| Importing a small sample model while the worker has nothing to do | The first file of an idle worker takes 37 to 41 ms instead of 60 ms. Every start of a worker would import a model that nobody asked for |
| Index loops instead of array methods, reused number buffers and fewer progress messages | No measurable difference |
