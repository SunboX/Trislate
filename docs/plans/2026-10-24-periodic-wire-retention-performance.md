# Periodic wire retention performance

The remaining slow import path repeatedly reconstructed repaired periodic wires to choose a missing seam and then reconstructed them again to intersect an edge with that seam. Recursive predecessor-owner lookups multiplied the projections and independent pcurve copies. The first structural divergence in this hot path was ownership and lifetime: reference intersects the face whose wires it already repaired.

The seam selection and intersection stages share a repaired face.

- Apply all topology replacements to the face before selecting a missing seam.
- Build the periodic cutting grid, pass that same face to shell assembly and intersect its wires with the grid.
- Existing diagnostic WASM `TraceStepTopology(..., {traceHealing: true})` confirms 25 selected missing-seam decisions during the ordinary transfer of the profiled input. Its complete topology and healing logs are retained with this investigation. This count is not directly interchangeable with JS wire-query counts across bounding and meshing stages.

`preparePeriodicMissingSeam` now retains the wires built during one seam-selection invocation. Intersections read those same repaired pcurves and return independent interval arrays. Separate repair invocations still construct independent mutable geometry. Both direct circular-cut collection and recursive predecessor-owner cuts use this context. No result survives the repair invocation, no broader projector cache was introduced, and no fixture identifiers, topology fingerprints or fitted thresholds select behavior.

## Allocation and work counts

Diagnostic counts for unterlaf, with identical complete signed-zero-aware source result digest before and after:

| Operation | Before | Retained wires |
| --- | ---: | ---: |
| Oriented periodic wire builds | 3,586 | 2,466 |
| Generated analytic pcurve occurrence requests | 52,106 | 27,989 |
| Earlier-owner circle-cut requests | 52,260 | 28,143 |
| Working UV snapshot registrations | 1,809,713 | 1,046,937 |
| Working UV clone requests | 907,160 | 556,237 |

These are invocation counts, not heap-byte measurements. CPU profiles show reductions in projection, copy factories, UV provenance and garbage collection. Initial standalone instrumented imports fell from approximately 6.95 to 4.7 seconds; the final alternating fresh-process benchmark below is the timing authority.

## Verification

The source suite passed 3,675 tests (11 skipped and 5 TODO), baseline passed 28 tests, and the 3 new focused context tests passed. There were no failures. The new synthetic tests cover coefficient/range preservation, retained identity within an invocation, independent mutable ownership between invocations, rotated supports, contractible holes, and predecessor cone owners.

The expanded reference matrix passed all 1,305 exact comparisons across six galleries and nine settings. The original galleries passed all 264 strict rendering comparisons in default, inch and foot units. Every complete source result digest across all 1,569 model/settings runs is unchanged, including signed zeros. The original galleries retain 64 pre-existing raw numeric differences against reference (22 default, 22 inch, 20 foot); this change does not resolve those differences. All 5,088 snapshotted source, fixture, test, tool and reference-distribution files remained unchanged during verification. The new context test was added after suite enumeration and was run separately.

Both original browser URLs have been checked. PCB: 68/68 ready cards, 34 matching pairs and camera pairs. AP203: 108/108 ready cards, all 54 pairs have no face-level mismatch and matching cameras. Its five pre-existing reference warnings remain included in the reference audit. The dedicated unterlaf view compares all 392 faces without face, boundary, or span mismatches; the screenshot is retained in the evidence directory.

## Fresh-process benchmark

Identical null parameters, three alternating baseline/candidate rounds, seven slow models (42 fresh processes), after all verification workers finished. Baseline is the current combined checkout immediately before this change, including the preceding pcurve and wire-chronology fixes. Timings measure import and tessellation, not GPU frame time. Every timing run also checks strict reference rendering and its complete signed-zero-aware source digest.

| Model | Before JS (s) | Retained wires JS (s) | WASM (s) | Observed change |
| --- | ---: | ---: | ---: | ---: |
| unterlaf | 6.236 | 4.551 | 0.722 | 27.0% faster |
| LQFP64 | 9.983 | 9.796 | 2.757 | 1.9% faster |
| jack_in_the_box | 10.154 | 10.027 | 2.128 | 1.3% faster |
| rear | 14.331 | 14.173 | 4.119 | 1.1% faster |
| st203-bapl | 8.532 | 8.522 | 2.287 | 0.1% faster |
| socks | 3.208 | 3.275 | 1.156 | 2.1% slower |
| turbine | 8.724 | 8.699 | 2.886 | 0.3% faster |

Unterlaf improves by 27.0%, but remains 6.30 times the reference WASM import time. The other three-run changes are small; the initial socks median is 2.1% slower with overlapping run ranges, so an additional five alternating pairs were measured. The five additional alternating socks pairs resolved that concern: across all eight runs per version its medians were 3.307 s before and 3.266 s after (1.2% faster). No broad speedup is claimed for those models.

## Remaining work

WASM performance has not been reached. This change removes reconstruction within a repair call; repeated reconstruction across independent bounding, tolerance and meshing stages remains visible in profiles. A diagnostic attempt to share predecessor contexts only within a recursive request did not reduce work and was not retained. A compact UV snapshot experiment was not retained: its three-run elapsed medians were 4,554 versus 4,462 ms (2.0%), with overlapping ranges and one slower paired run. It did not establish a substantial, consistent import-time gain. The experiment never changed production sources.

Topology publication currently constructs conical transfer wires before later owners change shared topology (`src/brep/planar/wires/wire-publication.mjs:68`). Consumers reconstruct these representations later. Retaining complete reference curve-on-surface ownership across those stages is a remaining investigation; any reuse must preserve topology replacements, ranges, working units, endpoint continuation, tolerances and wire-healing chronology. The current patch deliberately retains only a single repair invocation, whose complete input context is already fixed.

## Read-only transfer geometry keys

A second isolated probe found consistent additional savings by retaining the immutable curve portion of STEP parameter-projection keys: LQFP64 9,851 to 9,493 ms (3.6%), unterlaf 4,612 to 4,490 ms (2.6%). This avoids repeated pole/knot joins; it does not cache projection state or remove the target point, working scale or precision from the existing key. Reference STEP edge transfer binds the transferred edge while topology transfer context retains its geometry.

The production key uses a weak descriptor identity plus the opaque read-only transfer owner lifetime. Foreign mutable descriptors are encoded on every query. A new owner lifetime requires a new geometry prefix even when the descriptor object itself is reused. Uncached projection requests no longer build a key that they cannot use. The key's complete byte representation is otherwise unchanged.

Focused tests exercise mutable foreign curves and query points, descriptor reuse between transfer lifetimes, and 36 reference projection comparisons across polynomial degrees, target points, working scales and precisions. A deliberately unsafe identity-only cache fails the ownership lifetime regression. Version metadata is updated to 0.0.44. The earlier figures above describe the wire-retention change alone. The combined three-file change passed the final verification below.

On unterlaf, transfer-owned geometry key encoding fell from 213,977 full encodings to 390, with 213,587 owned cache hits. Numeric source output is unchanged. The compact-UV and recursive-owner experiments remain outside production.

## Removed unreachable fitted fallback

The ownership mutation review exposed an unused quadratic-cylinder strip sampler containing an exact edge/curve-family gate, a minimum pole-count gate, and orientation-dependent fitted deflection ratios. All three references were unused imports; there were no callers or exports through the public entry point. A diagnostic that throws if the old sampler executes still passes the SMD reference rendering comparison. Sampler traces show both affected strips use `reference-cylinder-face-frontier`, whose general curve/pcurve/frontier algorithms already reproduce reference output.

The 212-line `quadratic-bspline-cylinder-strip.mjs` and its three unused imports are deleted. No thresholds, vertex quotas, or replacement templates were added. Reference curve tessellator compares measured squared deflection with the edge deflection; the removed orientation-dependent bands have no role in that general rule. Existing boundary and reference parity tests remain unchanged. A fresh full suite, complete reference matrix and fresh-process benchmark now verify the pruned production source; the earlier combined measurements are retained separately.

Remaining allocation investigation: the wire-only CPU profile attributes 167.0 ms of 206.1 ms in `retainOrderedWorkingUv` self samples to missing-seam wire construction. Those queries discard their sampled UV arrays after choosing the seam and retaining coefficient/range references. A future optimization can investigate plain coordinate evaluation for these read-only queries, while preserving exact working-coordinate provenance for projection constructors, continuation seeds, bounds and meshing. No provenance suppression was introduced in this change.

`parametric-winding-edge-transfer.mjs` also computes an initial endpoint projection before overriding it with an existing transferred range. Reference retains that range on the bound edge. Avoiding discarded projections and retaining ranges across reconstruction stages are further reference ownership candidates; their cache and healing chronology still require explicit comparison before changing behavior.

## Final combined result (0.0.44)

Three alternating fresh-process rounds on the frozen combined source, after the complete source suite, baseline suite, browser check and reference matrix finished. The baseline is the same source snapshot from immediately before this continuation. All 42 complete source digests and strict reference rendering checks pass.

| Model | Before JS (s) | Final JS (s) | WASM (s) | Observed change |
| --- | ---: | ---: | ---: | ---: |
| unterlaf | 6.290 | 4.482 | 0.722 | 28.7% faster |
| LQFP64 | 9.966 | 9.582 | 2.757 | 3.9% faster |
| jack_in_the_box | 10.069 | 10.050 | 2.129 | 0.2% faster |
| rear | 14.187 | 13.927 | 4.080 | 1.8% faster |
| st203-bapl | 8.502 | 8.350 | 2.289 | 1.8% faster |
| socks | 3.226 | 3.274 | 1.162 | 1.5% slower |
| turbine | 8.644 | 8.642 | 2.868 | 0.0% faster |

Final tests: 3,681 source passes and 28 baseline passes, zero failures, 11 skips and 5 TODO. Both new test files are included in this full run. The expanded matrix passes 1,305/1,305 exact reference comparisons. All 264 original gallery/unit combinations preserve rendering parity; every source digest across all 1,569 audited combinations is unchanged. The 64 pre-existing raw numeric differences remain.

The final manifest verifies 5,090 source, test, fixture, tool and reference-distribution hashes. Geometry sources are byte-identical to the frozen sources. All inputs remained byte-identical during this final verification. The final unterlaf browser view has 392 matching faces, matching cameras and two ready cards; its screenshot was inspected and the isolated browser was closed.

The final eight-run socks check (three main runs plus five additional alternating pairs per version) measured medians of 3.225 s before and 3.239 s after, with overlapping ranges. No meaningful gain is claimed for that model. An earlier overlapping diagnostic batch was excluded in full, with raw rows preserved.

WASM performance is still not reached. Small changes outside unterlaf should be read with the individual timing ranges in the results. The preceding eight-run socks check belongs to the wire-only candidate; this final table measures the combined candidate separately.

Detailed results: [the archived JSON report](evidence/README.md#2026-10-24-periodic-wire-retention-performance-results-json). Durable source, reference, timing, browser and test evidence: [the archived run](evidence/README.md#2026-10-24-periodic-wire-retention-performance); its SHA-256 is recorded in [the archived run](evidence/README.md#2026-10-24-periodic-wire-retention-performance).
