# Retained periodic queries and working UV ownership

This continuation starts from the complete 0.0.44 working checkout verified in `2026-10-24-periodic-wire-retention-performance.md`. Earlier changes and unrelated work remain in place. Measurements compare this continuation with that frozen checkout, rather than with an older Git commit.

The current unterlaf profile still puts working UV snapshots, garbage collection, repeated periodic repair and generated cylinder pcurves among the main costs. Reference periodic wire shift correction reads and repairs its working wire (wire repair). Consecutive passes need not allocate another copy of privately owned JS chains. The ordinary copying entry point remains available for borrowed inputs. The box walk reads a scalar line coordinate with identical working-coefficient evaluation and division, and accumulates its minimum and maximum without disposable arrays.

Reference missing pcurve construction returns when the edge already has its curve on the surface (edge repair). Missing-seam queries now retain complete pure cylinder pcurve reconstructions inside the existing operation cache. The key covers geometry, source and working domains, scale, projection precision and endpoint continuation. Read-only operation ownership makes geometry-key lookup cheap. Foreign geometry and ordinary fresh projector calls keep their reconstruction path. Returned pcurves and probe arrays remain private and mutable.

Cache copy plans also retain the exact working UV provenance, including frozen probe arrays. A plan captures private immutable numerical snapshots rather than the original UV or projector. Mutation invalidates provenance for that copy, and returned working arrays stay independent. Forced-GC checks cover collection of the original curve and original UV arrays.

Rejected prototypes include complete parameter-key reuse without a repeatable timing benefit, and caching all cylinder projection calls. The latter added thousands of low-reuse keys on other models. The production boundary follows retained missing-seam topology queries; it does not select model names, IDs, topology fingerprints or fitted meshing parameters.


## Verification

The frozen candidate passed 3,699 source tests and 28 baseline tests, with zero failures, 11 skips and 5 TODO. The source suite includes the new cylinder retention and owned-wire cases and the extended copy-plan provenance/collection cases. The original copy factory fails the new provenance regression as expected.

All 1,305 expanded model/settings comparisons match reference exactly. All 264 original gallery/unit combinations preserve reference rendering parity, including hierarchy, retained-node correspondence, triangle ordering and metadata. Their existing 64 raw numeric differences remain (22 default, 22 inch, 20 foot). Every complete signed-zero-aware source result digest across all 1,569 audited combinations is unchanged from the immediate baseline.

Both requested browser galleries loaded every card (68/68 and 108/108), with matching cameras for all 88 pairs and no face-level mismatches. Five pre-existing AP203 reference warnings remain. Unterlaf separately has 392 matching faces and matching cameras. Screenshots were inspected, and the isolated browser session was confirmed closed before final timing.

Source/test/fixture/tool/distribution hashes cover 5,092 files and remain unchanged. Reference distribution and diagnostic WASM hashes also remain unchanged. Existing uncommitted work is preserved. Version metadata remains at the already prepared 0.0.44; nothing was published.

## Work removed

| Operation | Before | After |
| --- | ---: | ---: |
| Cylinder reconstruction | 25,417 | 4,821 |
| Working UV snapshots | 1,046,937 | 765,413 |
| UV clones | 556,237 | 326,409 |
| Oriented periodic wire reconstruction | 2,466 | 2,466 |

The candidate makes 21,224 retained cylinder queries and attaches preserved private UV provenance to 82,384 independently copied probe arrays. These are work counts, not heap-byte measurements.

## Final timing

Three alternating fresh-process rounds compare this continuation with the immediate frozen baseline. Source tests, reference audits and browser workers finished before timing. All 42 runs pass complete source-digest and strict reference rendering checks. Measurements cover import and tessellation, not GPU frame time. Small differences on other models should be read with the raw ranges in the results.

| Model | Before JS (s) | After JS (s) | WASM (s) | Observed change |
| --- | ---: | ---: | ---: | ---: |
| unterlaf | 4.404 | 4.104 | 0.725 | 6.8% faster |
| LQFP64 | 9.547 | 9.505 | 2.767 | 0.4% faster |
| jack_in_the_box | 10.057 | 10.355 | 2.192 | 3.0% slower |
| rear | 14.350 | 14.267 | 4.122 | 0.6% faster |
| st203-bapl | 8.446 | 8.409 | 2.290 | 0.4% faster |
| socks | 3.384 | 3.252 | 1.172 | 3.9% faster |
| turbine | 9.248 | 9.270 | 2.866 | 0.2% slower |

Five additional alternating jack pairs, combined with its three main runs, give eight runs per version. Their medians are 10.035 s before and 9.997 s after (-0.37%). Before ranges from 9.809 to 10.912 s; after ranges from 9.904 to 10.866 s. No meaningful gain is claimed for this model. All complete results and reference rendering checks remain unchanged.

WASM performance is still not reached. The profile shows reduced UV bookkeeping and garbage collection, with more time spent constructing exact projection keys and materializing independent curve copies. The 2,466 periodic-wire reconstructions are unchanged. Retaining reference healed-wire ownership through the complete topology replacement chronology remains a larger architectural opportunity; it must account for endpoint continuation, changed ranges and topology replacements rather than borrowing an owner's mutable projector or guessing from a model.

The discarded broad cylinder cache had low reuse in fresh projection work. On rear, even an owned-geometry analytic-only variant added 3,718 queries for 79 hits. Keeping the optimization in retained missing-seam queries avoids that overhead. Complete parameter-key reuse also showed no repeatable gain and was discarded.

Detailed results: [the archived JSON report](evidence/README.md#2026-10-24-periodic-query-allocation-performance-results-json). Durable evidence: [the archived run](evidence/README.md#2026-10-24-periodic-query-allocation-performance); its SHA-256 is recorded in [the archived run](evidence/README.md#2026-10-24-periodic-query-allocation-performance).
