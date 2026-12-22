# Ordered Projection And Continuation Performance Implementation

**Date:** 2026-07-16

**Status:** Complete; exact second-pass stages retained

## Goal

Continue the ordered near-WASM performance pass for `tork.stp`, `st203-bapl.stp`, `rear.stp`, `ph4m3-st.stp`, `piston.stp`, `bull.stp`, and `moon_buggy_asm.stp` without changing complete-result digests, geometry counts, triangle ordering, projection branches, or existing test behavior.

## Retained Structural Changes

### Exact cross-phase point-projection cache

The mesh-build context now owns one import-scoped `computedPointProjectionCache`. Bounding-box and curve-to-surface tolerance checks use a stable surface-entity key plus all three exact finite point coordinates, including signed zero, to share only the final UV result. Returned and stored UV arrays are cloned so callers cannot mutate shared state. Evaluator workspaces remain operation-scoped and are not retained by this cache.

### Exact coarse projection-lattice reuse

`BsplineSurfaceEvaluationContext` now retains the last rectangular global-projection lattice for one surface operation. The cache key includes the exact U and V bounds and both interval counts. Every point-dependent distance comparison, candidate ordering, Newton refinement, iso-line fallback, and final branch remains unchanged.

Coarse seed registration accepts scalar U and V values and allocates a UV pair only for one retained best candidate. This removes temporary arrays for rejected lattice points without changing comparisons or arithmetic.

### Reusing the previous UV coordinates in measurement scans

The surface tolerance check performs a complete global projection for the first B-spline curve sample, then uses the previous exact UV as the Newton seed for adjacent samples. Analytic owners retain the original global projection path.

The B-spline trim-bound scan applies the same rule independently for each edge. It resolves the exact curve parameter for each retained boundary point, performs one global projection at the start of the edge, and uses the previous UV coordinates as the starting point for each subsequent sample. Invalid samples clear the seed and restore the global path.

Continuation is intentionally limited to measurement phases. Classifier-loop UV construction remains globally projected because selected projection basins can affect retained triangles.

## Exact Gates

The retained three-run Tork measurements were `9.413 s`, `9.290 s`, and `9.376 s`, for a `9.376 s` median. All runs retained SHA-256 `6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5` and `88 / 11,929 / 10,609` meshes, triangles, and vertices.

The ordered second-pass ladder retained:

| Model                | Retained time | Meshes | Triangles | Vertices | Complete-result SHA-256                                            |
| -------------------- | ------------: | -----: | --------: | -------: | ------------------------------------------------------------------ |
| `tork.stp`           |     `9.376 s` |     88 |    11,929 |   10,609 | `6ee4b6fd0047175db95df03561e85106dcaf6ea60a0aa87e79f272c76f86f8c5` |
| `st203-bapl.stp`     |    `16.397 s` |     63 |    15,238 |   12,840 | `e1785dae12090e53e397553b2574b18f6c26b06aab8265162d3e8fba46858f0f` |
| `rear.stp`           |    `17.408 s` |     40 |    86,561 |   72,383 | `2cdadad44e9aaf980d97be5910d357b1190d38b85fa7b17a9710f3a3909577f5` |
| `ph4m3-st.stp`       |     `9.093 s` |      1 |     4,248 |    2,572 | `dc5b354655b3460197725a16440467d2e4c2bcd763ec7f47d5b6ded5ccc3a47d` |
| `piston.stp`         |     `1.847 s` |      7 |     4,901 |    3,674 | `dc8361c2cd7fc8bc099b4e7e8109f250d95382928e2d8860a56198b089948ddc` |
| `bull.stp`           |     `1.007 s` |      1 |     2,170 |    1,559 | `2c2d97a7b66becf52eaa1a96637787664efde3973b30dcf9709b809029665f15` |
| `moon_buggy_asm.stp` |     `2.083 s` |     19 |    14,323 |    8,130 | `6ef1ab53ceb9ec5d269756008e592d8175154c2b3c6d45364e3ddd7eb94dcb52` |

A final single-run ladder after formatting measured `9.425 s`, `16.300 s`, `17.837 s`, `9.379 s`, `1.740 s`, `0.961 s`, and `1.993 s` in the requested order, with the same hashes and counts.

Three clean Tork browser runs measured a `7.78 s` `src` median and a `1.17 s` WASM median, or `6.65x`. Both cards reached ready state without new browser errors. The WASM card remains a known geometry-mismatched reference for Tork, so matching its smaller workload is outside the exact-output gate.

## Rejected Stages

- Ending global projection when a coarse point was already within precision reduced time but changed Tork from 11,929 to 11,924 triangles.
- Broad evaluator-context lifetime and larger point-projection cache variants regressed complete-model time.
- A face-wide evaluator scope around trim bounds regressed Tork.
- Reusing merged boundary-loop UVs changed the complete-result digest.
- Loop-wide adjacent continuation changed Tork to 11,928 triangles and a different digest.
- Moving control replay ahead of generic loop construction did not meet the 5% retention gate.
- A trim-sample parameter-record reorganization preserved output but produced no repeatable complete-model improvement.

Reusing the previous solution preserved exact results for tolerance and trim-range measurement. It changed the UV coordinates used for classifying boundary loops.

## Verification

The final focused cache, context, projection, mesh-builder, uncertainty, and Tork tolerance-map gate passed `54 / 54`. The baseline WASM compatibility suite passed `28 / 28`. Formatting and `git diff --check` pass, and a post-format Tork import retained the locked digest and geometry in `9.425 s`.

The consolidated `src` suite completed with its existing parity and source-size debt, including PCB face/span/interior mismatches, periodic seam and cocircular replay assertions, and the large-file line-count inventory. The new cache, context, projection, mesh-builder, and ordered AP203 gates passed and introduced no additional failure family.
