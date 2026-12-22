# Bull near-WASM performance pass

**Status:** Shared optimization retained; Bull-specific experiment reverted; next ordered target is `moon_buggy_asm.stp`

## Scope and locked output

- Model: `bull.stp`
- Digest: `2c2d97a7b66becf52eaa1a96637787664efde3973b30dcf9709b809029665f15`
- Geometry: 1 mesh / 2,170 triangles / 1,559 vertices
- Ordered-program baseline: `4.430 s`

## Fresh retained-state evidence

The committed state after the earlier ordered targets completed exact imports in `1.679 s`, `1.600 s`, and `1.602 s`, for a sorted median of `1.602 s`. This is `63.8%` below the ordered-program baseline before any Bull-specific edit.

The exact baseline profile `/tmp/comparison-bull-baseline.kwoLno/CPU.20260716.000929.4695.0.001.cpuprofile` sampled a `1.731 s` import. Its leading aggregated self times were garbage collection (`0.114 s`), B-spline derivative-state evaluation (`0.097 s`), point projection (`0.087 s`), cached point evaluation (`0.085 s`), exact parameter-cache lookup (`0.071 s`), curve derivatives (`0.059 s`), and compiled control-block point evaluation (`0.051 s`). This is the same diffuse exact evaluator/projection cluster observed on Piston.

Three served browser measurements were:

| Run | `src` import + render | WASM import + render | Ratio |
| ---: | ------------------------: | -------------------: | ----: |
| 1 | `1.56 s` | `413 ms` | `3.78x` |
| 2 | `1.49 s` | `344 ms` | `4.33x` |
| 3 | `1.43 s` | `339 ms` | `4.22x` |

The median browser ratio is about `4.22x`. Bull is much faster than its initial state but remains outside the `2x` north-star ratio.

## Reverted experiment

A generic packed coarse-grid path was implemented under exact tests. It evaluated prepared B-spline grid points directly into one packed XYZ array and consumed scalar coordinates in the projector, avoiding one `[x, y, z]` allocation per coarse sample.

All 46 focused evaluator, context, projection, and source-contract tests passed. Bull and Piston retained their exact digests and geometry. The Bull smoke import increased to `1.688 s`, and the exact packed-path profile sampled `1.780 s`. Garbage collection fell only from `0.114 s` to `0.105 s`; the saved allocation cost was too small to offset the additional output dispatch. The complete production and test change was therefore reverted.

## Verification

- `node --test test/src/mesh/prepared-bspline-surface-grid.test.mjs test/src/mesh/mesh-builder-performance.test.mjs test/src/mesh/bspline-surface-evaluation-context.test.mjs`
  - 45 passed, 0 failed after full revert.
- Exact Bull output remained locked throughout the experiment.
- The worktree returned to the committed production state before this documentation was added.

Further Bull work should be coupled to a cross-model evaluator design that removes a meaningful part of derivative, cache, curve, and projection orchestration together. The packed-output boundary alone is not a measurable model-level win.
