# Piston near-WASM performance pass

**Status:** Shared optimization retained; Piston-specific experiments reverted; next ordered target is `bull.stp`

## Scope and locked output

- Model: `piston.stp`
- Digest: `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc`
- Geometry: 7 meshes / 4,901 triangles / 3,674 vertices
- Ordered-program baseline: `6.706 s`

Production changes must remain structural and exact. Sampling counts, tolerances, triangle ordering, fixture names, coordinates, and model-specific branches are outside scope.

## Fresh retained-state evidence

The committed state after the earlier ordered targets completed exact imports in `2.577 s`, `2.526 s`, and `2.592 s`, for a sorted median of `2.577 s`. This is `61.6%` below the ordered-program baseline before any Piston-specific edit.

The baseline CPU profile is `/tmp/comparison-piston-baseline.xdlhXA/CPU.20260716.000009.90385.0.001.cpuprofile`. The exact `2.759 s` profile is diffuse: garbage collection used `0.214 s`, while the largest aggregated code contributors were derivative-state evaluation (`0.154 s`), cached point evaluation (`0.115 s`), exact parameter-cache lookup (`0.114 s`), compiled control-block point evaluation (`0.110 s`), trimmed UV keys (`0.098 s`), and point projection (`0.097 s`). No single code family can close the remaining gap without a broader architectural change.

Three browser measurements from the served committed checkout were:

| Run | `src` import + render | WASM import + render | Ratio |
| ---: | ------------------------: | -------------------: | ----: |
| 1 | `2.58 s` | `505 ms` | `5.11x` |
| 2 | `2.59 s` | `437 ms` | `5.93x` |
| 3 | `2.51 s` | `468 ms` | `5.36x` |

The median browser ratio remains about `5.36x`, so Piston is much faster than its initial state but has not reached the `2x` north-star ratio.

## Reverted experiments

Two generic allocation reductions were implemented under focused tests and measured together:

1. pass coarse projection seed coordinates as scalars so discarded grid samples do not allocate UV arrays;
2. reuse operation-scoped intermediate arrays for the two stages of Horner evaluation for cached surface points.

All focused tests passed and the locked model digest/counts remained exact. Combined exact runs were `2.557 s`, `2.605 s`, and `2.566 s`, for a `2.566 s` median. The `0.4%` improvement is below the mandatory `5%` retention gate, so both production changes and their tests were reverted completely.

## Verification

- `node --test test/src/mesh/mesh-builder-performance.test.mjs test/src/mesh/bspline-surface-evaluation-context.test.mjs`
  - 40 passed, 0 failed after the full revert.
- Exact output remained locked throughout the experiments.
- No Piston-specific production change is retained.

Further Piston progress should come from a separately designed, cross-model evaluator architecture pass that removes a substantial portion of derivative, cache, and projection orchestration together. Micro-optimizing any one remaining contributor is not large enough to pass the retention gate.
