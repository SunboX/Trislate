# AP203 rendering performance and surface extrema grids

**Date:** 2026-07-20

**Status:** Implemented; focused verification complete, full suite attempted but blocked by pre-existing multi-hour coverage runtime

## Goal

Reduce the remaining AP203 compare-gallery `src` rendering time without changing complete serialized results, geometry, triangle order,
projection decisions, tolerances, or worker ceilings. First optimize the surface extrema grid and circular arc approximation, then capture
a fresh profile and complete a second optimization pass against the next measured bottleneck.

## Trace Baseline

The DevTools capture `Trace-20260720T055201.json.gz` recorded 54 `src` imports on two reusable compare workers. The leading per-model wall
intervals were:

| Model | Wall interval |
| --- | ---: |
| `tork.stp` | `33.912 s` |
| `rear.stp` | `30.542 s` |
| `jack_in_the_box.stp` | `24.636 s` |
| `moon_buggy.stp` | `13.773 s` |
| `piston.stp` | `5.302 s` |

For `tork.stp`, B-spline projection consumed about `27.6 s`; the hottest self-time modules were
`surface-extrema.mjs` (`15.6 s`) and `surface-evaluation.mjs` (`12.6 s`). The 44-by-44 grid evaluates surface points that depend only
on the surface and exact bounds, but currently rebuilds them for every projected 3D point. For `jack_in_the_box.stp`, circular Bézier evaluation
and its allocation-heavy de Casteljau work consumed about `4.8 s` of module self time.

## First Pass

### Exact surface extrema lattice reuse

- Extend the operation-scoped B-spline surface context with one exact surface extrema lattice entry.
- Key the entry by the complete exact U and V parameter sequences; do not merge signed zero or approximate values.
- Cache only point-independent parameter coordinates, evaluated surface points, and static edge geometry.
- Rebuild point-dependent distances and node ownership in the existing order for every projection.
- Preserve edge interpolation, face seed selection, root finding, final solution ordering, and all tolerances unchanged.

### Exact circular-approximation reuse

- Add a bounded exact cache for the pure circular-arc approximation inputs.
- Clone cached public results so callers cannot mutate shared state.
- Reuse one de Casteljau work buffer within each error scan while preserving the existing copy and interpolation statement order.

## Second Pass

After first-pass benchmarks, capture new CPU profiles for the leading remaining models. Retain one additional structural optimization only when
the new profile proves the target and repeated measurements improve. Expected candidates are replay-state cloning/adjacency, point-dependent distance calculations, or cached polynomial evaluation; the trace decides which candidate is implemented.

## Correctness Gates

- Write every behavior test first and observe the expected failure.
- Run focused context, surface extrema, circular-approximation, and performance-contract tests after each stage.
- Preserve complete-result digests and geometry counts for `tork.stp`, `rear.stp`, `jack_in_the_box.stp`, `moon_buggy.stp`, `piston.stp`,
  `bull.stp`, and `ph4m3-st.stp`.
- Preserve the committed complete-gallery timing-free structural digest where the repository tooling supports it.
- Run `npm run test:src`; inherited debt may remain, but no new failure family is acceptable.
- Run `git diff --check` and confirm that existing unrelated dirty files were not modified.

## Performance Gates

- Measure isolated models before and after each retained stage.
- Use at least three fresh runs for the leading model before claiming a median improvement.
- Re-profile after the first pass rather than assuming the previous hotspot remains dominant.
- Revert any stage that changes exact output or causes a repeatable material regression without an approved tradeoff.

## Implemented Result

The first pass retained both exact caches:

- `tork.stp` kept digest `6df6a134549ec32e9e7f68393e845199c9f93e31fbd2bad526051e17d4244334` and geometry
  `88 / 12,033 / 10,661`. A same-checkout diagnostic changed from `85.211 s` with surface extrema lattice reuse disabled to `80.153 s`
  with reuse enabled, a `5.9%` reduction. The final isolated confirmation completed in `81.531 s` with the same digest and counts.
- `jack_in_the_box.stp` kept digest `b5751a5810bd47f0b7ea0dba1c26d706b0b94676f1e01a335e50135d25c98f82` and geometry
  `56 / 171,738 / 92,642`. With circular result reuse disabled but the allocation-light error scan retained, the same checkout took
  `32.133 s`; exact reuse reduced that to `29.272 s`.

The fresh post-first-pass `jack_in_the_box.stp` CPU profile moved the leading avoidable costs to garbage collection (`5.226 s`), cloning the circumcircle index (`2.411 s`), replay-position remapping (`1.501 s`), and replay-state cloning (`1.361 s`). The second pass therefore:

- shallow-clones circumcircle maps and copies shared cells and circle records only on their first mutation;
- reuses the compaction pass's typed position index for replay-state remapping instead of flattening, deduplicating, and sorting all triangles
  a second time;
- preserves independent mutable clone behavior in both directions.

Three final exact `jack_in_the_box.stp` runs completed in `23.946 s`, `24.593 s`, and `24.262 s`, for a `24.262 s` median. Relative to the
same-checkout `32.133 s` diagnostic control, the retained combined pass is `24.5%` faster. The current Node measurements are intentionally not
compared directly with the browser trace's two-lane worker timings.

The final CPU profile confirmed that copy-on-write cell mutation reduced `bindTriangleNodes` self time from `1.284 s` to `0.423 s`, while
garbage-collection self time fell from `4.111 s` to `3.243 s`. The leading remaining individual costs are now cached B-spline point evaluation
(`1.840 s`), trimmed UV key construction (`1.311 s`), replay-state cloning (`1.255 s`), and the shallow selector-map clone (`1.067 s`). Those
are candidates for a future separately measured pass; none was changed without another exactness design.

All `31` complete circular, constrained-Delaunay, replay-index, and structured-patch tests passed. The two new surface extrema tests also passed,
and `git diff --check` was clean. The combined focused run exposed four already-present failures in untouched B-spline projection and
source-contract tests. `npm run test:src` was started and progressed through the suite, but its final `format-coverage.test.mjs` worker was
stopped after a matching pre-existing worker had already consumed about four hours of CPU without finishing. Only the newly started suite was
stopped; the older user-owned processes were left untouched.
