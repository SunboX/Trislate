# Ph4m3-st near-WASM performance pass

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

**Status:** Retained; next ordered target is `piston.stp`

## Scope

Optimize generic triangle insertion-tier and packed-map ordering used by `src` while preserving the complete `ph4m3-st.stp` result. No model-name, fixture, coordinate, or topology special case is permitted.

## Locked output

- Digest: `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d`
- Geometry: 1 mesh / 4,248 triangles / 2,572 vertices
- Fresh pre-pass median: `10.708 s` (`10.896 s`, `10.665 s`, `10.708 s`)
- Ordered-program baseline: `12.893 s`

## Retained implementation

1. Replace per-triangle object, filtered-array, mapped-array, and `flatMap()` construction in `orderTrianglesByInsertedVertexTier()` with parallel scalar arrays and direct indexed output writes.
2. Replace nested bucket/block maps in `buildPackedMapTriangleOrderRanks()` with one validated copied ID array sorted by the same packed integer set bucket, block-chain, and set-bit order.
3. Preserve the original stable comparator tie-breaks and invalid-order fallback exactly.
4. Cover both rewrites against embedded pre-change reference implementations, including duplicate IDs, invalid IDs, multiple packed blocks, and bucket collisions.

## Results

The exact post-pass runs completed in `9.885 s`, `9.972 s`, and `9.895 s`, for a sorted median of `9.895 s`. Every run retained the locked digest and geometry. The median is:

- `7.6%` below the fresh pre-pass median;
- `23.3%` below the ordered-program baseline.

The retained CPU profile is `/tmp/comparison-ph4-final.MTBpDN/CPU.20260715.235736.87146.0.001.cpuprofile` and sampled an exact `10.148 s` import. `orderTrianglesByInsertedVertexTier()` fell from `0.827 s` self time before the pass to `0.141 s`; packed-map rank building no longer appears among the leading self-time contributors. Replay link attachment/construction, mutable edge-index construction, adjacency building, and garbage collection are now the leading generic clusters.

## Verification

- `node --test test/src/mesh/triangle-insertion-tier-order.test.mjs test/src/mesh/replay-state-link-index.test.mjs test/src/mesh/mutable-triangle-edge-index.test.mjs test/src/mesh/structured-bspline-polygon-patches.test.mjs`
  - 39 passed, 0 failed.
- Three exact `tools/profile-src-import.mjs` retention runs preserved the digest and all geometry counts.
- `git diff --check` passed.

The deeper replay-state rewrite was intentionally deferred: it owns persistent link/triangle allocation semantics and needs a separately isolated exact oracle before changing it. The next ordered model pass is `piston.stp`.
