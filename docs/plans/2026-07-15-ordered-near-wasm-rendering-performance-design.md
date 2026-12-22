# Ordered Near-WASM Rendering Performance Design

**Date:** 2026-07-15

**Status:** Two seven-target implementation passes complete; exact-output gates retained; `2x` north star not yet reached

## Objective

Bring `src` active import and rendering time as close as safely possible to the WASM path for these models, in this exact order:

1. `tork.stp`
2. `st203-bapl.stp`
3. `rear.stp`
4. `ph4m3-st.stp`
5. `piston.stp`
6. `bull.stp`
7. `moon_buggy_asm.stp`

The primary performance objective is at most `2x` the measured WASM active time for every target. The stretch objective is at most `1.5x`.
These ratios are north-star targets rather than permission to trade correctness for speed. Exact serialized results, rendering structure, numeric
behavior, deterministic ordering, and the repository's existing regression inventory remain hard gates.

The implementation must remain universal. Production code must not contain model names, fixture paths, known coordinates, fixture-derived
templates, or thresholds selected from a recognizable sample.

## Live Baseline

One fresh isolated run on committed `main` established the current ordered starting point:

| Model                | Active time | Meshes | Triangles | Vertices | Complete-result SHA-256                                            |
| -------------------- | ----------: | -----: | --------: | -------: | ------------------------------------------------------------------ |
| `tork.stp`           |  `57.004 s` |     88 |    11,929 |   10,609 | `6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5` |
| `st203-bapl.stp`     |  `35.028 s` |     63 |    15,238 |   12,840 | `e1785dae12090e53e397553b2574b18f6c26b06aab8265162d3e8fba46858f0f` |
| `rear.stp`           |  `37.933 s` |     40 |    86,561 |   72,383 | `f1b578cd56539e9b22ff20bd8818e92485ab6bd9c985cdfbba0e02934425f269` |
| `ph4m3-st.stp`       |  `12.893 s` |      1 |     4,248 |    2,572 | `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d` |
| `piston.stp`         |   `6.706 s` |      7 |     4,901 |    3,674 | `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc` |
| `bull.stp`           |   `4.430 s` |      1 |     2,170 |    1,559 | `2c2d97a7b66becf52eaa1a96637787664efde3973b30dcf9709b809029665f15` |
| `moon_buggy_asm.stp` |   `4.935 s` |     19 |    14,323 |    8,130 | `6ef1ab53ceb9ec5d269756008e592d8175154c2b3c6d45364e3ddd7eb94dcb52` |

These are single-run routing values. Every retained optimization will use three fresh isolated pre/post runs and sorted medians. Fresh browser
measurements will establish the corresponding WASM active times and ratios before final acceptance.

## Profile Evidence

The exact `tork.stp` CPU profile sampled a `56.748 s` import. Its ten leading B-spline basis, surface-evaluation, and fixed-cache contributors
total `32.899 s` of self time. The largest individual contributors are:

| Contributor                                   | Self time |
| --------------------------------------------- | --------: |
| Generic B-spline basis derivatives            | `5.998 s` |
| Surface point dispatch and scalar preparation | `5.147 s` |
| Control-block point evaluation                | `4.408 s` |
| Cached polynomial derivative-state evaluation | `3.484 s` |
| Fixed exact-parameter cache `get`             | `3.200 s` |
| General surface derivative-state evaluation   | `2.707 s` |
| Cached basis resolution                       | `2.277 s` |
| Generic B-spline basis values                 | `1.871 s` |
| Fixed exact-parameter cache `set`             | `1.822 s` |

The source STEP structure contains 463 degree-1/2 tensor surfaces and only 66 surfaces involving degree 3 or higher. The previous pass
specialized degree 3, so `tork.stp` now exposes the unspecialized linear/quadratic path and repeated scalar grid-evaluation overhead.

The fresh `st203-bapl.stp` profile sampled a `35.040 s` import. It is dominated by degree-5 to degree-11 surfaces. Its surface point paths use
`9.732 s` self time, while basis resolution, calculation, cache access, and derivatives use another `7.130 s`. It therefore needs the same
prepared grid interface plus a high-degree allocation/cache pass rather than low-degree-only unrolling.

The fresh `rear.stp` profile sampled a `38.431 s` import. Surface point, control-block, cached polynomial, derivative-state, and fixed-cache
work account for more than `15 s` of self time before the remaining triangulation work. This confirms that the prepared evaluation work is a
shared structural optimization, not a `tork.stp` special case.

## Considered Approaches

### Low-degree microkernels only

Add exact degree-1 and degree-2 basis and derivative implementations. This is isolated and low risk, and should benefit `tork.stp`,
`piston.stp`, and `bull.stp`. It leaves repeated span lookup, cache lookup, grid dispatch, high-degree allocation, and control-block traversal
untouched. It cannot plausibly close the measured gap alone.

### Prepared tensor evaluation plus exact kernels

Prepare the U and V axis states for Cartesian grids and iso-line batches once, then evaluate points in the same U-outer/V-inner and
control-point order used by the scalar path. Combine this with exact degree-1/2 kernels and later profile-driven high-degree workspace reuse.
This is the selected approach because it removes redundant orchestration and allocation while preserving every arithmetic operation that
determines geometry.

### Sampling reduction or more workers

Reducing projection samples, subdivision, refinement, or tolerance could produce a large headline improvement but can change selected
projection basins, triangle topology, and reference parity. Adding workers can improve a browser makespan but does not reduce isolated active
CPU time and can increase cloning and memory pressure. Neither is part of this pass.

## Architecture

### Exact basis kernel module

Move the basis algorithms from the already oversized `surface-evaluation.mjs` into a focused
`bspline-basis-evaluation.mjs` module. Preserve the existing exports through `surface-evaluation.mjs` so callers do not change.

Add exact degree-1 and degree-2 value and derivative paths. Each path must preserve the generic Cox-de Boor statement order, zero-denominator
branches, array shapes, final derivative scaling, signed zero, and `NaN` behavior. The current generic evaluator remains the fallback for
every other degree.

### Prepared tensor-grid point evaluation

Add a focused `prepared-bspline-surface-grid.mjs` module. Its internal API accepts a surface, ordered U parameters, ordered V parameters, and
the current clamp option. It resolves normalized parameters, spans, basis arrays, and operation-scoped surface entries once per axis value.
It then evaluates each Cartesian pair in the same order as the current nested projection loops.

The point kernel retains the current U-outer/V-inner control traversal, basis multiplication, coordinate accumulation, weight accumulation,
and denominator branch. The optimization may hoist immutable array references, dimensions, span indices, and control blocks, but it must not
reassociate sums or tensor contractions.

The existing scalar evaluator remains authoritative and is the fallback when a surface or parameter batch cannot be prepared. The batch API
returns the same point arrays that repeated scalar calls would return and has no externally observable cache state.

### Projection integration

Use the prepared tensor-grid evaluator for the rectangular coarse projection scan. Construct the U and V parameter arrays with the existing
`lerp` expressions, then consume returned points in the existing nested order. Candidate registration, duplicate handling, seed ordering,
distance comparison, Newton refinement, iso refinement, tolerances, and iteration limits remain unchanged.

After the rectangular grid is retained, use the same prepared interface for fixed-axis iso-line scans only when a fresh profile proves the
scalar calls remain material. This is a separate retain-or-revert stage.

### Exact cache leaf sharing

The basis and derivative caches currently store the same derivative-order-zero basis row in independent leaf maps. If `tork.stp` remains
cache-bound after prepared grids and low-degree kernels, introduce one exact span/parameter leaf with optional basis, first-derivative, and
second-derivative slots. Derivative evaluation may populate the basis slot from its exact order-zero row.

No rounding, tolerance bucketing, cross-surface sharing, or approximate lookup is allowed. This stage is optional and retained only after a
failing cache-behavior test and a repeatable complete-model win.

### High-degree workspace reuse

After `tork.stp` passes its gate, reprofile `st203-bapl.stp`. If temporary `ndu`, left/right, and derivative-work arrays remain leading costs,
add degree-keyed scratch workspaces to the operation-scoped evaluation entry. Output arrays remain newly owned or cache-owned; only temporary
scratch storage may be reused. Every reused cell must be overwritten before reading, and the generic stateless evaluator remains available
outside an operation scope.

### Sequential target ladder

Targets advance strictly in the requested order. For each model:

1. Capture three exact isolated baselines and one CPU profile from the current retained commit.
2. Select the largest generic self-time family not already addressed.
3. Add one failing behavioral, exactness, allocation, or source-structure test.
4. Implement the smallest structural change that satisfies the test.
5. Run focused correctness tests and three post-change timings.
6. Retain only a repeatable model-level win with an exact digest and no earlier-target regression.
7. Commit the retained stage before profiling the next target.

Changes discovered for a later model may benefit earlier ones, but every earlier digest, geometry summary, and median remains a regression
gate. A repeatable earlier-model slowdown above `5%` requires reverting the stage unless the user separately approves the tradeoff.

## Correctness And Test Strategy

### Basis tests

- Extend the test-local generic reference to degrees 1 and 2.
- Cover randomized expanded knot vectors, repeated knots, zero-width spans, boundary parameters, periodic windows, signed zero, extreme finite
  magnitudes, `NaN`, and derivative orders from zero through the degree.
- Require `Object.is` for every scalar and exact nested array shapes.
- Prove the generic fallback for degrees 0 and 4 through 11 remains unchanged.

### Prepared evaluation tests

- Compare every prepared-grid point with the current scalar evaluator using `Object.is` for every coordinate.
- Cover rational and non-rational surfaces, periodic and non-periodic axes, degrees 1, 2, 3, 5, and 11, repeated knots, single-value axes,
  rectangular grids, clamped parameters, and allowed out-of-domain parameters.
- Verify U-outer/V-inner result ordering and scalar fallback behavior.
- Compare projection results before and after batch integration on synthetic, repository-owned B-spline surfaces.

### Cache and workspace tests

- Preserve exact cache hit identity, overwrite, clear, bounded-entry, span-switch, and same-span/different-parameter behavior.
- Prove derivative order-zero sharing only returns the exact array produced by the derivative evaluator.
- Prove temporary workspace reuse never aliases returned arrays and remains isolated by evaluation context and surface.

### Model and repository gates

- Preserve every digest and geometry count in the live-baseline table.
- Run focused B-spline, surface context, projection, structured replay, and performance tests after each stage.
- Run `npm run test:src` after every retained target stage and `npm test` before final completion because browser/example compatibility is in
  scope.
- Record inherited failure families separately. No new failure family is acceptable.
- Run `git diff --check`, formatting checks, and source line-count checks.

## Performance Acceptance

For each target, report three raw pre-change runs, three raw post-change runs, sorted medians, exact digest, geometry counts, top profile self
times, and the resulting WASM ratio.

The first retention objective is a `20%` median reduction for `tork.stp`. Later targets require at least a `10%` median reduction from their
current retained baseline or a clearly measured shared optimization that moves them within `2x` of WASM. If a stage produces less than a
`5%` model-level gain, remove it unless it is required by a later independently measured stage.

After all seven isolated targets, capture three fresh complete browser galleries from the verified current checkout. Every run must complete
108/108 cards, retain 34 match / 15 mixed / 5 reference-issue summaries, produce no new console or page errors, and preserve canonical
timing-free SHA-256 `21bfcae0da9a2fc5198e26448970f6ef0f2cda9974c0e28e11a34485e22b252e`.

The prior gallery median of `121.033 s` missed the existing `113.391 s` gate. This pass must first beat `113.391 s`; the stretch objective is
to continue toward the WASM critical path while exact profile-backed improvements remain.

## Error Handling And Fallbacks

- Unsupported, malformed, or empty surfaces use the existing scalar behavior.
- A prepared batch that cannot resolve one axis state falls back for the complete batch so result ordering stays simple and deterministic.
- Cache/workspace limits remain bounded and operation-scoped; no long-lived model graph is retained accidentally.
- Numeric invalidity follows the existing evaluator's propagation and denominator branches. The optimization must not sanitize or clamp new
  values.

## Ordered execution results

The retained exact medians after the first complete ordered pass are:

| Model                | Ordered baseline | Retained median | Reduction |
| -------------------- | ---------------: | --------------: | --------: |
| `tork.stp`           |       `57.004 s` |      `17.270 s` |   `69.7%` |
| `st203-bapl.stp`     |       `35.028 s` |      `18.654 s` |   `46.7%` |
| `rear.stp`           |       `37.933 s` |      `22.680 s` |   `40.2%` |
| `ph4m3-st.stp`       |       `12.893 s` |       `9.895 s` |   `23.3%` |
| `piston.stp`         |        `6.706 s` |       `2.577 s` |   `61.6%` |
| `bull.stp`           |        `4.430 s` |       `1.602 s` |   `63.8%` |
| `moon_buggy_asm.stp` |        `4.935 s` |       `2.406 s` |   `51.2%` |

Every model retained its locked complete-result digest and geometry counts in the final ordered regression ladder. Browser measurements still place the measured targets outside the `2x` north star: Tork is about `14.5x`, Piston `5.36x`, Bull `4.22x`, and Moon Buggy assembly `5.12x`. The pass therefore records substantial exact speedups without claiming near-WASM completion.

The second complete pass retained three additional universal stages: caller-scoped exact surface-point projection reuse, operation-scoped reuse of the exact rectangular B-spline projection lattice, and Newton iteration seeded from the previous point for adjacent samples in the tolerance and trim-bound measurement phases. The final retained medians are:

| Model                | Ordered baseline | First-pass median | Second-pass median | Total reduction |
| -------------------- | ---------------: | ----------------: | -----------------: | --------------: |
| `tork.stp`           |       `57.004 s` |        `17.270 s` |          `9.376 s` |         `83.6%` |
| `st203-bapl.stp`     |       `35.028 s` |        `18.654 s` |         `16.397 s` |         `53.2%` |
| `rear.stp`           |       `37.933 s` |        `22.680 s` |         `17.408 s` |         `54.1%` |
| `ph4m3-st.stp`       |       `12.893 s` |         `9.895 s` |          `9.093 s` |         `29.5%` |
| `piston.stp`         |        `6.706 s` |         `2.577 s` |          `1.847 s` |         `72.5%` |
| `bull.stp`           |        `4.430 s` |         `1.602 s` |          `1.007 s` |         `77.3%` |
| `moon_buggy_asm.stp` |        `4.935 s` |         `2.406 s` |          `2.083 s` |         `57.8%` |

Three clean single-model Tork browser runs measured `src` at `7.79 s`, `7.78 s`, and `7.70 s`, and WASM at `1.21 s`, `1.17 s`, and `1.15 s`. The medians are `7.78 s` and `1.17 s`, reducing the browser ratio from `14.52x` after the first pass to `6.65x`. The WASM card is a known non-parity reference for this model, with 310 faces and 276 face-geometry mismatches, so its lower geometry workload cannot be used as a correctness-preserving sampling target.

The final profile no longer has one dominant exact optimization target. Rational B-spline sampling accounts for about `4.55 s` inclusive, trim-bound measurement for `1.26 s`, tolerance calculation for `0.98 s`, and garbage collection for `0.84 s`; the remaining self time is distributed across surface and curve evaluation, projection, and triangulation. Broader continuation, early projection exits, and classifier-loop reuse were measured and rejected because they changed the locked mesh digest or triangle count. The retained implementation therefore represents the current exact-output boundary rather than a claim that the `2x` north star has been reached.

## Non-Goals

- No fixture-specific logic, known coordinate tables, model allowlists, or filename checks.
- No sampling-count, subdivision, projection-tolerance, deflection, Delaunay-predicate, or triangle-order changes.
- No approximate cache keys, parameter rounding, float32 conversion, SIMD approximation, or algebraic reassociation.
- No new browser worker count or scheduling change until isolated CPU work is reduced.
- No branch or worktree creation, even if the checkout becomes dirty.
- No package version bump until the complete correctness, performance, and browser gates pass.
