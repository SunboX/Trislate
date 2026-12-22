# AP203 Trace Follow-up Rendering Performance Design

**Date:** 2026-07-15

**Status:** Approved for implementation

## Objective

Reduce the `src` rendering time substantially beyond the current aggressive-pass result without changing importer output, meshing order,
rendering behavior, or existing test expectations. The implementation must remain generic: no model names, fixture coordinates, fixture-derived
templates, or file-specific thresholds may enter production code.

The retained full-gallery baseline is the three-run median of `125.990 s` recorded after the previous aggressive pass. This follow-up targets at
least another 10% reduction, or `113.391 s` or less, with a 15% reduction, or `107.092 s` or less, as the stretch target. Performance is a
retention gate, not a correctness trade: complete-result digests and the canonical browser comparison digest must remain exact.

## Evidence From The New Trace

The supplied `~/Downloads/Trace-20260715T115924.json.gz` spans `108.685 s`, but it begins after the gallery run was already in
progress. Its first captured STEP request is `mycami2.stp`, followed by 16 later entries. It is therefore a 17-model tail trace, not a valid
replacement for the complete-gallery baseline.

The captured work is CPU-bound in JavaScript workers. GPU tasks total about `0.312 s`; layout, rendering, and DOM work are not meaningful
bottlenecks. Aggregated CPU-profile self time identifies these dominant families:

| Hot path                                      | Aggregate CPU self time |
| --------------------------------------------- | ----------------------: |
| `evaluateBsplineBasisFunctions`               |              `17.521 s` |
| `evaluateBsplineBasisFunctionDerivatives`     |              `13.000 s` |
| `evaluateBsplineSurfacePointFromControlBlock` |              `16.000 s` |
| `FixedBsplineParameterCache.get`              |               `9.730 s` |
| `FixedBsplineParameterCache.set`              |               `4.690 s` |
| `DenseRankEdgeCandidateQueue.shift`           |              `10.762 s` |
| `browser-mesh-job-runner.assignNextJob`       |               `6.877 s` |
| Garbage collection                            |               `4.103 s` |

The queue cost is highly concentrated. A nested mesh-worker profile running from about `7.471 s` to `31.666 s` attributes `9.704 s` to
`DenseRankEdgeCandidateQueue.shift`. The next STEP request begins immediately afterward. Source inspection shows that `shift` advances through
every empty numeric rank one slot at a time. Mutable triangulation can leave large rank gaps, so the nominally dense representation becomes a
linear sparse scan.

The B-spline cost is broad across the long-lived importer workers and multiple nested workers. The current exact-parameter cache performs an
outer span-map lookup and an inner parameter-map lookup for most non-last values; a miss then pays the evaluator plus another pair of map
lookups during insertion. The trace indicates that varying projection parameters make this overhead material even after the previous
operation-scoped cache work.

The `assignNextJob` attribution is synchronous structured-clone work performed by `worker.postMessage`, not a scheduling loop. Every nested
mesh job clones a potentially large face graph from an already-background importer worker. That importer worker then waits while two nested
workers do the computation.

## Considered Approaches

### 1. Queue and cache-locality changes only

Replace sparse rank scanning and avoid repeated outer span-map lookups. This is the lowest-risk path, but it leaves over `30 s` of captured
B-spline kernel self time and most nested-worker cloning untouched. It is unlikely to satisfy the requested scale of improvement by itself.

### 2. Combined exact-output-safe pass

Optimize the sparse queue, common B-spline kernels, exact-parameter cache locality, and worker-lane topology as independent stages. Each stage
has a correctness gate and an isolated performance gate. This is the selected approach because it attacks the three distinct trace-backed
cost families without changing sampling decisions or numeric tolerances.

### 3. Compact transferable mesh-job representation

Encode linked face graphs into a purpose-built transferable typed-array format for nested workers. This could remove more structured-clone
cost, but it introduces a second internal geometry representation and a large serialization/deserialization correctness surface. It is
deferred unless the combined pass leaves worker transfer as a leading measured bottleneck.

## Selected Architecture

The pass consists of three independently retainable production stages. The implementation order starts with the most isolated structural
cost, then the numeric kernels, then worker dispatch. A stage that is correct but does not produce a repeatable complete-import win will be
removed rather than accumulated speculatively.

### Hierarchical occupied-rank lookup

`DenseRankEdgeCandidateQueue` keeps its current external contract and its exact ascending-rank semantics. The direct `edgeIdsByRank`,
`ranksByEdgeId`, and `versionsByEdgeId` indexes remain the authoritative identity/version data.

The queue adds an occupancy index over rank blocks. Rank insertion marks the corresponding occupancy bit; removal, displacement, and shift
clear it. `shift` finds the first occupied rank at or after `minimumRank` by skipping empty blocks and then locating the least significant set
bit. If one bitmap level remains measurably expensive for very large sparse ranges, a summary bitmap over occupied base words may be added.

The lookup must never determine ordering from edge keys or floating-point geometry. It only accelerates discovery of the minimum integer rank
that the existing scan would eventually reach. Rank movement, stale-record validation, displaced identities, and re-enqueue behavior remain
unchanged.

### Exact common-degree B-spline kernels and span-local cache access

The public B-spline evaluator functions retain their signatures and result shapes. Common degree/order combinations receive explicit internal
fast paths only when they can reproduce the generic algorithm's operation order exactly. The generic Cox-de Boor and derivative algorithms
remain the fallback for all other combinations.

The first candidates are basis degrees 1, 2, and 3 and derivative orders up to 2 because these cover the normal surface-point, tangent, and
curvature paths. The optimized kernels may eliminate loop-control and temporary-array work, but they must preserve each subtraction,
addition, multiplication, division, zero-denominator branch, and final derivative scaling in the same order as the reference algorithm.
Polynomial reformulation, algebraic reassociation, approximation, and tolerance changes are explicitly excluded.

`FixedBsplineParameterCache` also retains the parameter map for the most recently accessed span. Consecutive different parameters in one span
then avoid the outer `Map.get(span)` in both `get` and `set`. The existing exact last-entry fast path remains first. Cache clearing must reset
both last-entry and last-span state.

Sharing derivative order-zero basis arrays into the plain-basis cache is an optional measured substage. It may be retained only if isolated
instrumentation proves meaningful repeated point/derivative parameters and the additional insertion does not regress unique-parameter
workloads.

### Caller-participating background mesh lane

The compare page already executes each `src` import in a reusable background worker. When the nested browser mesh runner is explicitly
configured to include its caller, that background importer worker participates as one mesh-computation lane and the runner creates one fewer
nested worker. With the current requested count of two, execution remains two-way parallel: one local background-worker lane plus one nested
mesh-worker lane.

Jobs share one monotonically increasing `nextJobIndex`. Local and nested lanes claim jobs from the same queue. Nested results continue through
worker messages; local results pass through the same result collector without structured cloning. Completion order remains unconstrained, and
`assembleMeshLookupFromJobResults` continues to restore semantic order by the existing `order` field.

Caller participation is opt-in. Direct browser-main-thread users retain the current all-worker behavior, so the library does not introduce
new UI-thread blocking. The compare import worker enables the option because it is already isolated from rendering and input handling.

Worker-construction failure retains the existing serial fallback. A local-lane or nested-lane error rejects the dispatch once, terminates
remaining nested workers, and ignores later completions. Progress callbacks from both lanes continue through the existing face-completion
contract.

## Data Flow

1. The compare scheduler assigns a model to a reusable `src` import worker.
2. That worker fetches, parses, links, and builds semantic/topology data as today.
3. Mesh jobs are collected in stable semantic order.
4. With caller participation enabled, the importer worker claims one job locally while one nested worker receives another job.
5. Both lanes use the same optimized B-spline evaluators and deterministic triangulation logic.
6. The hierarchical occupancy index accelerates minimum-rank queue selection without changing the selected record.
7. Results are collected in completion order and sorted by the existing stable job order before serialization.
8. The compare page receives the same result shape and renders it through the unchanged viewer path.

## Correctness And Test Strategy

Development follows test-driven stages.

### Queue tests

- Add a large-gap test that currently forces slot-by-slot scanning.
- Differentially compare randomized insert, move, remove, displace, shift, stale-version, and re-enqueue sequences against
  `IndexedEdgeCandidateQueue` or an explicit ascending-rank oracle.
- Assert identical returned record identity and order, not only equal ranks.
- Extend source/performance guards to require occupied-rank lookup in the production legalizer and forbid a linear empty-rank loop.

### B-spline tests

- Implement a test-local copy of the current generic algorithms as the exact reference.
- Compare all optimized degree/order combinations over deterministic randomized expanded knot vectors, repeated knots, zero-width spans,
  boundary parameters, `-0`, large/small magnitudes, and representative periodic span inputs.
- Require `Object.is` for every scalar, preserving signed zero and `NaN` behavior where applicable.
- Verify exact rational/non-rational and periodic/non-periodic surface point and derivative states.
- Verify cache hit identity, clear behavior, overwrite behavior, span switches, and same-span different-parameter access.

### Worker-runner tests

- Use controllable fake workers and a local runner to prove the requested total lane count, exactly-once job execution, stable result coverage,
  progress forwarding, out-of-order completion handling, local rejection, nested rejection, and worker-construction fallback.
- Assert that caller participation is disabled by default and enabled only by explicit options in the background compare worker.
- Keep the main-thread direct-import behavior unchanged.

### Repository verification

- Run focused tests after each stage.
- Run `npm run test:src` after all `src` changes.
- Run `git diff --check` and formatting checks.
- Record inherited failure families separately; no new failure family is acceptable.

## Exact Model Gates

Run at least three isolated imports for each of these models and require exact complete-result digests, mesh counts, triangle counts, and vertex
counts against the current committed baseline:

- `moon_buggy.stp`
- `piston.stp`
- `mycami2.stp`
- `nasty_cheese.stp`
- `ph4m3-st.stp`
- `st203-bapl.stp`

The queue-focused stage must demonstrate a repeatable `ph4m3-st.stp` improvement. The B-spline stage must demonstrate a repeatable win on the
slow B-spline family without regressing the small-model medians beyond normal process variance. The worker-lane stage must be measured in the
browser compare path because Node timings cannot represent structured cloning or nested-worker startup.

## Browser Acceptance

Capture three complete gallery runs from a clean reload, starting before the first model request and ending after all 54 models settle. For
each run record:

- elapsed time;
- completed card count and state summary;
- console/runtime errors;
- canonical comparison digest;
- the checkout commit served.

The median must be `113.391 s` or less to meet the 10% target. `107.092 s` or less satisfies the 15% stretch target. Every run must retain the
current canonical digest and comparison-state counts. A final trace must confirm that the targeted cost moved and identify the next dominant
hot path rather than relying on elapsed time alone.

## Non-goals

- No fixture-specific shortcuts, coordinate tables, filename checks, or model allowlists.
- No changes to meshing tolerances, subdivision decisions, triangle ordering, or numeric predicates.
- No rendering-quality reduction or progressive/incomplete result presentation.
- No new task branch or worktree.
- No compact transferable geometry format in this pass unless a later approved design adds it.
