# Rejected tolerance-propagation and working-surface experiments

## Scope

This pass tests two structural changes against the existing local 0.0.49 importer: indexed tolerance publication and reuse of converted B-spline support during wire-tolerance checks. The final measured candidate retained tolerance publication only, after removing scaled-surface reuse in a component comparison. Both experiments were ultimately rejected: the Node improvement was small and browser imports regressed. Production and package metadata are restored to the previous 0.0.49 implementation; nothing is published. The measured 0.0.50 candidate is retained only in the evidence archive. Earlier parser/transfer changes remain in both variants. Imported-result caching stays off by default for SRC and WASM.

Acceptance requires complete signed-zero-aware output digests to match, reference numerical and ownership regressions to pass, the repo-owned source/baseline suites to pass, and separate fresh-import measurements. No geometry approximation, fixture selection, target mesh count, changed repair chronology or changed numerical threshold is introduced.

## Implementation

Maximum face tolerance in mesh topology operations takes the maximum of the face, incident-edge and incident-vertex tolerances. The JavaScript publication step previously walked repeated owner records and recalculated every face maximum on each publication.

The candidate indexes each face's edge/vertex dependencies and retains exact numeric tolerance cells. Only incident faces recompute their maxima when a value changes. Destination maps are still populated in their original face order, including fresh or edited face maps. Single-use graphs retain the original linear pass; dependency indices are built only when a private graph recurs. Owner records remain ordinary Maps and objects. Reference missing-seam/owner replacements explicitly invalidate the dependency index.

Privately constructed edge/vertex maps can additionally retain a changed-ID journal during the active synchronous STEP operation. Logging begins only when an indexed reader subscribes: unused maps do not accumulate events, and the first reader always inspects current values completely. The existing monotone publication helper records its completed writes after subscription. This avoids polling every tolerance cell on later publications. The journal retains at most 4,096 events; an expired subscriber performs a complete inspection. Operation tokens reject stale cursors across imports. Neither retention nor compaction selects different geometry. Foreign maps still receive full value inspection, and foreign graphs, Map subclasses, custom Map hooks, nonnumeric tolerances and aliased input/destination maps keep the original full publication path.

The separate scaled-surface experiment retained the multiplication-before-evaluation order required by vertex tolerance correction in edge repair. It reused converted support through the established `resolveStepDerivedGeometry` ownership scope and preserved complete outputs, but the combined timing results did not justify keeping it. Production retains its original per-wire support construction. Every measured request runs a fresh import; private publication journals live only within that import.

## Diagnostic work counts

Instrumentation lives outside production source and is excluded from timing. Complete output digests match the original importer. An additional diagnostic recomputes every indexed face publication through the original full calculation: all 126 checked LQFP64 publications and 86 rear publications match, including target-map insertion order.

| Work                                                  | LQFP64 before | LQFP64 candidate | rear before | rear candidate |
| ----------------------------------------------------- | ------------: | ---------------: | ----------: | -------------: |
| Owner-record visits, including new index construction |     1,107,456 |           34,608 |     569,650 |         33,962 |

The polling-only index prototype still performed 898,884 relevant tolerance-cell reads for LQFP64 and 452,917 for rear. The private changed-ID journal reduced those counts to 16,893 and 15,556 respectively. These are work counts, not percentages of whole-import time. The rejected surface experiment reduced rear's scaled support constructions from 1,090 to 103, but the final implementation keeps the original 1,090 constructions.

## Measurement method

Controls freeze all changed pre-existing implementation modules. Both Node variants use the same loader transport, with the original sources supplied at their ordinary dependency URLs for the control. Five fresh-process rounds alternate before/after order over seven models. The public default `ReadStepFile` call is timed; file reads, module initialization, explicit pre-import GC and result hashing are outside that interval. Inputs and complete results are hashed independently of timing. Source, test, example and reference-reference hashes are checked before and after the run.

Browser timings use one local server implementation and origin, with `/before/` and `/after/` module prefixes selecting control/candidate source. Each request creates an actual source import worker with `cache: false`. One untimed warmup per model/variant precedes five alternating rounds. Timing includes worker construction, fetching, engine loading, importing and geometry transfer through result receipt; viewer construction and drawing are excluded. Browser output digests normalize binary geometry while retaining exact numeric distinctions.

The source and baseline suites finish before final Node timings; browser timings run afterward. The final source verification uses the repository's existing `CAD_TEST_CONCURRENCY=4` setting; every source test still runs. Final browser measurements use five rounds. Exploratory combined, polling-only and converted-support-only trials are separate from the final comparison.

## Results

The measured candidate is **rejected**. The sum of seven Node model medians decreased from **34,861 ms to 34,459 ms (1.15%)**, while the browser measurements regressed. This sum is a benchmark aggregate, not the gallery wall-clock duration. Individual runs vary substantially; the small Node aggregate gain does not establish a general speedup.

| Node default import            | Before, ms | Candidate, ms | Time reduction |
| ------------------------------ | ---------: | ------------: | -------------: |
| LQFP64.step                    |      6,884 |         6,617 |         +3.88% |
| rear.stp                       |     10,673 |        10,612 |         +0.57% |
| jack_in_the_box.stp            |      6,049 |         6,013 |         +0.61% |
| ESP_12.step                    |      2,915 |         2,952 |         -1.24% |
| turbine.stp                    |      3,901 |         3,856 |         +1.18% |
| M8                        |      1,682 |         1,715 |         -1.96% |
| nist_ftc_10_asme1_ap242-e2.stp |      2,756 |         2,695 |         +2.21% |

Positive reduction means faster; negative means slower. Medians use five alternating rounds. All 70 complete Node output digests match across variants.

| Browser worker through result | Before, ms | Candidate, ms | Time reduction | WASM reference, ms |
| ----------------------------- | ---------: | ------------: | -------------: | -----------------: |
| LQFP64.step                   |      4,818 |         5,000 |         -3.78% |              1,724 |
| rear.stp                      |      8,121 |         8,145 |         -0.30% |              2,599 |

The browser uses Chrome 156 on the same Apple M3 Max. Source medians use five alternating rounds, with one excluded warmup per variant/model. All 20 timed and four warmup source results match their control digest. The unchanged WASM reference uses three rounds and one excluded warmup per model, on the same server with the same fresh-worker/cache-off boundary, measured afterward. These timings exclude rendering; no rendering speedup is claimed. The browser requests are fresh worker imports, but the warmups mean this is not an empty HTTP/module-cache or cold OS-cache benchmark.

WASM results are stable within that engine. LQFP64 has the same normalized complete digest across engines; rear has different full digests, so these timing references do not establish universal reference numeric parity. Source and WASM rear both return 40 meshes and 72,633 vertices.

The earlier combined candidate improved the seven-model Node aggregate by only 0.14%. A rotating three-way component comparison favored removing scaled-support reuse, but the final isolated candidate still failed the browser comparison. The reduced traversal and allocation counts were therefore insufficient evidence to ship either experiment.

## Verification and restoration

- The final measured candidate passed `CAD_TEST_CONCURRENCY=4 npm run test:src`: **4,275 pass**, 11 skipped, 5 TODO, zero failures. `npm run test:baseline` passed **28 tests**, zero failures. The eight new focused tests also passed. These candidate tests and modules are archived, and were removed from the active checkout on rejection.
- Diagnostic original-algorithm recomputation matched **212/212** indexed publications, including face-map order. Source/test/example/reference-reference hashes remained unchanged throughout final timing.
- Restoring the prior implementation matched **all 1,543** input fingerprints from the earlier full-suite-validated 0.0.49 baseline (4,295 pass, zero failures). This restoration preserves earlier parser, transfer, metadata and cache-control work. No full suite was repeated on the byte-identical restored implementation.
- After restoration, the actual comparison page completed both fresh imports, saved-model caching was unchecked, all **1,558 faces** matched, and the browser reported no errors.
- No numerical thresholds or approximation settings changed; neither rejected experiment remains in production.

## Evidence and replay

[Machine-readable results](evidence/README.md#2026-10-29-tolerance-propagation-performance-results-json) retain every final timed sample, warmups, output digests, work counts and verification summary. [Evidence manifest](evidence/README.md#2026-10-29-tolerance-propagation-performance) lists SHA-256 hashes for the [replay archive](evidence/README.md#2026-10-29-tolerance-propagation-performance). The archive includes both rejected source snapshots, controls, tests, benchmark/diagnostic scripts and concise verification logs. Full verbose logs remain in ignored local output. No CAD file bytes, reference binaries or private developer-machine paths are included.

Extract the archive at the repository root. `REPLAY.md` in `output/import-propagation-performance-20261029/` explains the immutable Node loader and same-origin browser replay server. The selected-candidate M8 replay was smoke-tested after restoring production, and its complete digest matches the measured candidate. Replay depends on unchanged surrounding inputs recorded by the manifests.
