# Remaining gallery performance: replay and reference iso projection

This follow-up continues the reference extrema performance work in local version 0.0.38.
The objective of matching WASM import/render time on every model remains open.

## Geometry and performance changes

- Retriangulation around inserted vertices updates one live domain. The pre-control walk now transfers its exclusively owned replay branch between insertions instead of copying every link, triangle, packed-map bucket and circle selector. The first insertion still materializes the ordinary independent branch. Failed retries retain their existing node IDs and graph history.
- The registered pre-control insertion session keeps its exclusively owned coordinate buffers and live replay graph after the first ordinary insertion. Reference Delaunay vertex insertion changes elements/links without reallocating already registered range nodes. The session preserves failed registrations, active-node retries, packed-map order and pre-frontier indices; unknown nodes fall back to ordinary allocation.
- Candidate membership tests retain their existing `trimmedUvKey` equality and unused-node rules. A conservative box around the candidate batch avoids formatting unrelated active nodes. Its margin derives from the existing `toFixed(12)` key width, and is unrelated to mesh tolerances. With cleanup disabled, allocation already guarantees that candidates remain registered, so a retained-node key table is unnecessary.
- B-spline isocurve extraction locates its knot span once and evaluates the whole local tensor pole lattice in a single B-spline evaluation operation. JS now follows that operation, preserving each multiply/add and homogeneous division rather than allocating a fixed-axis curve for every output pole.
- Isoparametric curve projection rejects a boundary iso when its bounding-box distance exceeds the current best distance. The expanded complete pole hull is a conservative superset of the box produced by reference spline bounding box refinement; it therefore proves a subset of the same rejection decisions. The expansion is reference linear tolerance (1e-7 in working units). Nonpositive weights or invalid bounds disable this rejection.
- Curve projection solver performs its global extrema/segment projection directly. The preceding JS surface lattice and golden-section search supplied only an unused global-solver seed. Successful ordered curve projection now returns before that redundant work. The previous fallback remains available when ordered projection cannot return a point. Exact prepared iso geometry and bounds still remain reusable across distinct targets.
- Tangency region extension and ordered insertion maintain parameter extrema incrementally. JS now retains those extrema rather than repeatedly scanning growing tangent zones. Segment bounding boxes are computed once while preserving reference segment-pair discovery order.
- Pcurve approximation tries line fitting before dense projection. The analytic source-curve path now does the same, with two endpoint projections on nonperiodic supports and the additional two probes only on periodic supports. A rejected line reuses its already evaluated XYZ samples for the dense walk. Exact operation-scoped pcurve caching also covers analytic curves, including the domain, all working scales and all precision/endpoint inputs; LRU eviction removes one oldest entry instead of clearing the entire cache.
- Local polynomial evaluation computes only the requested derivatives. JS now avoids allocating unrequested derivative vectors and avoids copying already independent nonrational results. A single active knot span can be returned before computing unused knot epsilon, using the validity rule for the final span. Multi-span boundary selection is unchanged.
- Numerical diagnostics follow a synchronous operation scope, avoiding repeated environment lookups inside curve/surface polynomial loops. Standalone evaluators still read current flags. Generated pcurve and grid caches end at the same synchronous import/job boundary.
- Reference extrema workspaces can be reused across short-lived evaluator scopes when the entire surface and both parameter arrays match exactly. Keys retain signed zeros, sparse-array distinctions, non-finite values and hidden data properties. Accessors, functions, symbols and foreign/cyclic objects bypass caching. Numeric workspace storage and keys have a 64 MiB budget; eviction changes only recomputation. Each target refreshes distance/ownership scratch, and nested evaluations retain independent scratch.

- Vertex lookup uses a cell filter before vertex proximity test. Control-batch registration now uses a conservative point-cell index while retaining the existing exact inspector predicate, nearest-coordinate choice and earlier-registration tie result. Replay also precomputes its existing strict 1e-9 earlier-duplicate decisions once for each immutable batch/session. Neither operation merges coordinates or changes node allocation. Unsafe/non-finite cell coordinates use a complete scan. Cells are four existing predicate radii wide; the 2^48 quotient guard bounds rounding error and proves that a matching point must be in a neighboring cell.

All changes use runtime geometry and topology. No model names, topology fingerprints, output templates, target counts or new refinement quotas occur in production logic.

## Evidence and experiments

- The additive reference `TraceBSplineSurfaceNewton` diagnostic accepts line/circle/ellipse source curves and an optional preceding source interval. It calls the actual curve projection onto a surface projector, allowing code-owned generated supports to compare line fitting decisions and pcurve output independently of full-import wire state. The existing CMake WASM target was rebuilt successfully; checked-in `dist/` files remain untouched.
- Before the boundary gate, a generated planar support made six JS static iso projections while the compiled reference implementation made only projections 2 and 5. The new gate reproduces those reference calls across twelve degree/weight/working-scale combinations.
- Tensor iso evaluation is bitwise equal to independent scalar evaluation across unequal degrees and knot spans, rational weights, periodic axes and extrapolation.
- An instrumented import observed 15,331 extrema calls but only 384 exact surface/grid combinations for `LQFP64`; 6,232 local grid builds previously repeated those combinations.
- A final parameter-lookup review also covered finite insertions after NaN history: binary lookup falls back to the original traversal when it encounters an unordered value. Four focused parameter tests pass, including an independent linear oracle over 8,000 mixed-history operations and logarithmic-read verification on a dense finite polygon.
- Registered-session tests compare every exported UV field, link, triangle, deleted ID and circle-cell map against the ordinary copied branch across different polygon boundaries, reference scales, duplicate/rejected registrations and both output-order modes. Point lookup tests compare an independent complete scan across tolerance/cell boundaries, nearest ties, retries, budgets, very small/large scales and non-finite coordinates.
- Full-query result memoization was also measured. Despite many duplicate queries, key/retention costs did not produce a convincing end-to-end improvement, so that experiment was removed. Additional iso and shared-curve coefficient caches were likewise removed after inconclusive measurements. A temporary reference-circle-selector pre-gate experiment also failed to show a convincing end-to-end gain and was not applied. A separate attempt to reduce circle-selector allocations measured a slower median across three alternating runs (5.770 s versus 5.346 s) and likewise remains outside the library. Broadening reconstruction caching to analytic supports also showed no convincing gain: exact key construction and independent result copies cost more than those inexpensive analytic projections. That loader-only experiment was not applied.
- Early isolated observations retained complete result digests: `jack_in_the_box` decreased from about 30–33 s to about 23 s, `LQFP64` from about 42 s to about 24 s, and `st203-bapl` from about 41 s to about 22 s. These observations are superseded by the repeated fresh-process measurements below.

## Repeated fresh-process measurements

Three alternating runs per engine/implementation produced these medians. “Before” restores the preceding performance pass in an isolated loader, and “after” uses the final library. Every complete source-result digest matched in all six source runs per model. Both CLI timings include result JSON digest creation and exclude engine/module initialization and file I/O. The machine was also running the consolidated suite, so the individual times have variable background load.

| Model | SRC before | SRC after | WASM | SRC speedup |
| --- | ---: | ---: | ---: | ---: |
| socks.stp | 9.10 s | 5.64 s | 1.39 s | 1.61× |
| jack_in_the_box.stp | 37.14 s | 16.13 s | 2.36 s | 2.30× |
| LQFP64.step | 46.95 s | 23.61 s | 2.96 s | 1.99× |
| st203-bapl.stp | 42.52 s | 17.04 s | 2.44 s | 2.50× |
| rear.stp | 32.20 s | 17.98 s | 4.46 s | 1.79× |
| turbine.stp | 10.99 s | 10.55 s | 3.12 s | 1.04× |

WASM time is still lower for every model in this measured group. In particular, turbine is only 4% faster in the median and its third pair is slower; the change is within the observed run variability. The current library does not claim to have reached the overall target. Per-model audit times, all 54 benchmark rows, complete digests and verification status are in [the machine-readable report](evidence/README.md#2026-10-22-replay-iso-performance-results-json).

## Remaining reference ownership work

The retained-pcurve investigation located a larger architectural gap: JS's `prepareStoredPcurveProjectionWalkState` keeps predecessor endpoint UVs, while reference missing pcurve construction installs the complete curve on the edge and immediately returns on later non-seam pcurve presence test requests. Sharing a whole JS predecessor result cannot yet replace every request safely. The current owner evaluator also performs endpoint-line reconstruction, transferred-domain selection, working-unit conversion and per-face precision selection; seam occurrences can retain separate representations. Reuse must establish those same reference ownership/range/precision boundaries before bypassing construction. No endpoint seeds, ranges, numerical precision or retained-node requirements were relaxed to obtain the measured gains.

## Verification

The complete audit after analytic projection, derivative allocation and the registered replay session passed all 88 models, with every SRC complete-result digest unchanged from the original baseline. It measured 240.502 s total SRC import time; this is an observational audit measurement under shared-machine load, not an isolated benchmark. The final audit including the point-cell lookup also passed 88/88 with all complete-result digests unchanged. Its total SRC time was 255.555 s under heavier shared-machine load; the repeated paired fresh-process runs above are the more useful performance comparison.

Both requested browser galleries were checked again after the point-cell lookup: 68/68 PCB cards and 108/108 AP203 cards ready, no face-level geometry/boundary/span mismatches, and exactly matching paired camera parameters for all 88 models. AP203 retained its five existing WASM-reference issue annotations; each annotated model still reported no face-level mismatches. Final viewport screenshots were visually inspected. No example/UI code was changed.

**`CAD_TEST_CONCURRENCY=6 npm test` passed: 3,334 passed, 0 failed, 0 cancelled, 11 skipped and 5 TODO (3,350 total; 1,401.1 seconds).** This consolidated run includes every SRC and baseline test. The final combined focused run passed all 19 tests, including rebuilt reference analytic/iso controls, replay transfer, point lookup, explicit null options and mixed-NaN parameter history. The strict reference audit compares hierarchy, metadata, face spans, every Float32 position/normal, ordered triangle connectivity and unused-node retention. Final complete JSON digests are also checked against the original baseline.

Concurrent fixture and manifest additions were observed after this verification run began. They are outside this performance change and the two audited galleries; they were preserved in place.

The commands below apply the same procedure to generated scenes. The reported measurements used the [archived inputs](evidence/README.md#retired-step-inputs-and-tests).

```sh
CAD_TEST_CONCURRENCY=6 npm test
node tools/audit-gallery-reference-parity.mjs --strict-render --output /tmp/gallery-reference-parity.json
node tools/profile-src-import.mjs test/testfiles/step-scenes/stepped-sleeve.step
node tools/profile-src-import.mjs test/testfiles/step-scenes/gear-array.step
```
