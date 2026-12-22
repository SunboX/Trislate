# Rear Near-WASM Performance Pass

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

**Date:** 2026-07-15

**Status:** Shared optimization retained; Rear-specific experiments reverted; next model is `ph4m3-st.stp`

## Goal

Reduce exact `rear.stp` active import time as the third target in the approved ordered near-WASM pass without changing the complete serialized
result, geometry totals, deterministic ordering, or the repository's existing parity inventory.

## Locked Current Baseline

- Complete-result SHA-256: `2cdadad44e9aaf980d97be5910d357b1190d38b85fa7b17a9710f3a3909577f5`
- Geometry: `40 / 86,561 / 72,383` meshes / triangles / vertices
- Current exact runs after the retained Tork and St203 shared work: `22.868 s`, `22.642 s`, and `22.680 s`
- Sorted current median: `22.680 s`
- Original ordered-pass routing value: `37.933 s`
- Shared reduction from the original routing value: `40.2%`
- Current CPU profile: `/tmp/comparison-rear-near-wasm.EAnekf/CPU.20260715.234059.69871.0.001.cpuprofile`

The current profile completed in `22.441 s`. The remaining time is distributed across GC (`1.610 s`), general surface derivatives
(`0.944 s`), compiled surface points (`0.803 s` plus `0.666 s` in the complete plain kernel), coarse projection (`0.758 s`), control-block
resolution (`0.737 s`), Lawson legalization (`0.732 s`), paired edge-index mutation (`0.672 s` plus `0.659 s`), and fixed cache access
(`0.603 s` reads and `0.515 s` writes). No single untouched exact cluster is large enough to promise a safe near-WASM step.

## TDD Experiments And Decisions

Three generic changes were implemented behind failing source and exactness contracts:

1. Bound compiled active control blocks by the larger basis-cache limit instead of the polynomial-cache limit.
2. Mutate the two already-owned legalizer triangle triplets in place instead of allocating two replacement arrays per flip.
3. Skip validity and weight branches for complete non-rational derivative control blocks while preserving basis and accumulation order.

Focused context, high-degree derivative, constrained-Delaunay, mutable-edge-index, and performance tests passed, and every model smoke retained
the locked digest and geometry. Exact runs remained around `22.208 s`, `22.336 s`, and `22.532 s`, while a diagnostic profile varied up to
`22.953 s`. The combined median improvement remained below the mandatory 5% retention threshold, so every Rear-specific production and test
change was reverted.

## Verification And Existing Debt

- The locked complete-result digest and `40 / 86,561 / 72,383` geometry were stable across all baseline and experimental runs.
- The focused experimental suites passed before the changes were reverted.
- The archived AP203 comparison (`79b3499ecd01:test/src/compat/steptools-ap203-rear-parity.test.mjs`) failed on clean committed `main` because the current JS output has `86,561`
  triangles and `72,383` vertices while the baseline WASM output has `86,635` triangles and `72,633` vertices. This is current baseline parity
  debt and was not introduced by the performance pass.
- The worktree was returned to the exact retained St203 commit after the sub-5% experiments were rejected.

The retained result for Rear is therefore the shared 40.2% reduction already delivered by the preceding structural optimizations. Further
Rear work should wait for a new profile-backed algorithmic opportunity rather than accumulating marginal cache complexity.
