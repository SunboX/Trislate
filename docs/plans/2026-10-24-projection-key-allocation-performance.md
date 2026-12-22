# Exact projection-key allocation and periodic-wire investigation

This continuation starts from the frozen checkout verified in `2026-10-24-periodic-query-allocation-performance.md`, with the earlier authorized changes preserved. The initial library version was the prepared 0.0.44; concurrent mesh-control work advances the combined checkout to 0.0.45 and is preserved. This continuation performs no publication.

## Reference ownership and measured repetition

Keep any existing curve on the surface when repairing an edge. Before closing a missing seam, apply the recorded topology replacements and pass the resulting face to shell assembly. Shifting a wire by a period requires the retained endpoints and a copy of the translated coefficients. Reusing an earlier projection sequence or sharing mutable projection state could change those inputs.

A fresh diagnostic reference run reports 392 faces, 1,290 edges and 25 selected missing-seam decisions. Instrumented JS reconstructs 2,466 periodic wires. Grouping by owner/bound and ordinary projection settings yields 140 groups but 145 complete wire outputs. Five groups have multiple output and endpoint-seed sequences. There are 148 distinct seed sequences overall. The diagnostic IDs are retained in evidence only; they never select production behavior. Comparing the first distinct outputs finds both full-period changes in retained projection probes and low-bit changes in evaluated U coordinates and translated line origins. These retained values participate in later projection and meshing. This confirms that face identity alone cannot safely eliminate repeated reconstruction.

The retained implementation changes only operation-local cache bookkeeping:

- Successful geometry interning returns a positive scalar token, with rejected geometry remaining a disjoint tagged data value. Tokens are never recycled during an operation, including after eviction or descriptor-scope expiration.
- Exact tuple encoding skips descriptor inspection of the private rest-argument array. Nested caller data receives the ordinary exact inspection, including sparse arrays, hidden properties, signed zero, non-finite values, accessors and cycles. The tuple encoding is byte-identical to ordinary exact array encoding.
- A linked recency list promotes cache hits without deleting and reinserting their Map slots. Byte budgets, replacements, oversized-write behavior and eviction order remain the same. The existing per-entry storage estimate includes the links.

On unterlaf, these changes remove 99,940 token-wrapper allocations and 50,369 Map promotion delete/reinsert pairs. The 2,466 wire reconstructions remain. These are work counts, not heap-byte measurements.

A conical retained-endpoint prototype, a broader projection-prefix interner and earlier-owner guards did not show an additional repeatable improvement and were discarded. They are present only in the reproducibility evidence. No model identifiers, topology fingerprints, meshing constants or output buffers were changed.

## Remaining ownership boundary

`reference-bspline-shared-wire-healing.mjs` already increments its component revision while preparing reference transfer-order faces. Its `applySharedRange` writes replacement `transferredParameterRange` values into every edge owner. Periodic reconstruction also reads the evolving endpoint walk in `bspline-curve-rails/sampling-core.mjs`, and the periodic spline-owner context publishes an in-progress sentinel before traversing preceding owners. A future retained-wire representation must account for those ranges, continuation values, preparation state and repair stage. The first differing wires and their endpoint-seed sequences are saved in `wire-first-divergences.json`; this continuation adds no face-only memoization.

## Verification

The frozen combined candidate passed 3,707 source tests and 28 baseline tests, with zero failures, 11 skips and 5 TODO. The new tuple tests verify byte-identical encoding and safe rejection. A 3,000-operation independent Map-order reference verifies cache reads, replacements, promotions and byte-budget eviction, including oversized writes and scalar/object/symbol keys.

All 1,305 expanded model/settings comparisons match reference exactly. All 264 original gallery/unit combinations preserve reference rendering, retained-node correspondence, triangle ordering, hierarchy and metadata. The existing 64 raw numeric differences remain (22 default, 22 inch, 20 foot). The initial isolated cache candidate preserves all 1,569 complete signed-zero-aware source result digests. The combined source independently passes the same 1,305 exact reference and 264 rendering comparisons, and preserves all 264 original gallery/unit source digests across the concurrent mesh-control patch.

Both browser galleries loaded all cards (68/68 and 108/108). All 88 pairs have identical camera parameters and no face-level mismatch. The five existing reference warnings remain. A separate unterlaf page reports 392 matching faces. Screenshots were inspected, and this continuation's isolated browser session was confirmed closed before final timing.

The initial live-checkout source run passed but its final hash check detected concurrent mesh-control edits and version 0.0.45. That mixed-revision test run is preserved separately and superseded by an existing immutable combined-source suite. Its source hashes match our combined snapshot; its pre-control baseline is byte-identical to our initial cache candidate. This reuses observed frozen verification after independently checking its reports and source hashes. The 5,097-file combined snapshot and all 1,264 timing-module hashes identify the validated sources. Reference diagnostic/distribution and source hashes remain unchanged. A later concurrent `consumeReplayState` control change and its enlarged regression are outside the full-suite snapshot and remain under separate verification. Our four production modules remain identical to their validated versions; the updated control regression also passes with our frozen source in a 12-test focused check. Existing uncommitted changes remain in place; this continuation performs no publication.

## Final timing

Two complete alternating fresh-process rounds compare frozen combined sources after both verification and the existing mesh-control timing completed. Both timing variants include the concurrent mesh-control edits; only this continuation's four cache/key modules differ. All 28 selected runs preserve complete source result digests and pass strict reference rendering checks. Timings measure import and tessellation, not GPU frame time. The third round is preserved as diagnostic data and excluded in full after another source suite started; its process evidence and timing outlier are saved in `timing-contention.json`. Two samples per variant are limited evidence. Other models, including the slower LQFP64 samples, need further quiet timing before a general performance claim.

| Model | Before JS (s) | After JS (s) | WASM (s) | Observed change |
| --- | ---: | ---: | ---: | ---: |
| unterlaf | 4.393 | 4.214 | 0.732 | 4.1% faster |
| LQFP64 | 9.561 | 9.858 | 2.802 | 3.1% slower |
| jack_in_the_box | 9.393 | 9.278 | 2.164 | 1.2% faster |
| rear | 13.977 | 14.024 | 4.119 | 0.3% slower |
| st203-bapl | 8.510 | 8.615 | 2.322 | 1.2% slower |
| socks | 3.299 | 3.299 | 1.178 | no measurable change |
| turbine | 9.386 | 8.993 | 2.925 | 4.2% faster |

WASM performance is still not reached. Periodic wire reconstruction remains the larger ownership issue: complete retained topology, physical ranges, endpoint continuation and repair chronology must participate before another cache can remove that work safely. This continuation adds no geometry or model-specific rules.

Detailed results: [the archived JSON report](evidence/README.md#2026-10-24-projection-key-allocation-performance-results-json). Durable evidence: [the archived run](evidence/README.md#2026-10-24-projection-key-allocation-performance), with its SHA-256 recorded in [the archived run](evidence/README.md#2026-10-24-projection-key-allocation-performance).
