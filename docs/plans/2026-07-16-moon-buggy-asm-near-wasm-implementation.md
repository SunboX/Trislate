# Moon Buggy assembly near-WASM performance pass

**Status:** Two generic projected-fit optimizations retained; ordered seven-model pass complete

## Scope and locked output

- Model: `moon_buggy_asm.stp`
- Digest: `6ef1ab53ceb9ec5d269756008e592d8175154c2b3c6d45364e3ddd7eb94dcb52`
- Geometry: 19 meshes / 14,323 triangles / 8,130 vertices
- Ordered-program baseline: `4.935 s`
- Fresh retained-state baseline: `3.746 s` median from `3.746 s`, `3.689 s`, and `3.770 s`

## Profile evidence

The fresh exact profile `/tmp/comparison-moon-asm-baseline.ywb5LA/CPU.20260716.001513.10815.0.001.cpuprofile` sampled a `3.830 s` import. Dense projected B-spline normal-equation accumulation dominated at `1.115 s` self time. The implementation built complete mostly-zero basis rows and then accumulated every control-point pair even though a B-spline parameter has at most `degree + 1` active basis functions.

The next material repeated operation was solving the same coefficient matrix independently for the projected U and V components. Pivot selection and coefficient elimination depend only on that shared matrix.

## Retained implementation

### Active-support normal equations

Value and derivative constraints now resolve their B-spline span and accumulate only the active `(degree + 1) x (degree + 1)` support. Row values, right-hand-side operations, and matrix products retain the dense reference's arithmetic order for every nonzero entry.

This stage reduced the exact median to `2.544 s`, from `2.553 s`, `2.522 s`, and `2.544 s`.

### Shared U/V factorization

Projected U and V control coordinates now use one coefficient-matrix elimination while retaining independent right-hand sides and iterative-refinement state. The public single-system helper delegates to the shared implementation and preserves input ownership. Exact oracle tests compare both systems with two independent copies of the previous augmented solver, including refinement and non-finite handling.

The final exact runs were `2.446 s`, `2.406 s`, and `2.402 s`, for a sorted median of `2.406 s`. This is `35.8%` below the fresh baseline and `51.2%` below the ordered-program baseline.

The final profile `/tmp/comparison-moon-asm-final.YjtJvl/CPU.20260716.003107.23858.0.001.cpuprofile` sampled a `2.562 s` exact import. Dense normal-equation accumulation is absent from the leading contributors. Shared linear-system elimination uses `0.062 s` self time; the leading remaining costs are surface point evaluation (`0.182 s`), garbage collection (`0.173 s`), derivative-state evaluation (`0.152 s`), and cached point evaluation (`0.142 s`).

## Browser measurements

Three served compare-page measurements were:

| Run | `src` import + render | WASM import + render |   Ratio |
| --: | ------------------------: | -------------------: | ------: |
|   1 |                  `2.18 s` |             `426 ms` | `5.12x` |
|   2 |                  `2.23 s` |             `417 ms` | `5.35x` |
|   3 |                  `2.18 s` |             `468 ms` | `4.66x` |

The component-wise browser medians are `2.18 s` and `426 ms`, or about `5.12x`. The compare page retains the existing 19-mesh JS output and reports the same two known face-level geometry/span mismatches against WASM.

## Verification

- 26 focused projected-curve, B-spline, range-splitter, and uncertainty tests passed.
- The exact seven-model regression ladder retained every locked SHA-256 digest and geometry count.
- `moon_buggy_asm.stp` completed the final ladder run in `2.429 s` with its locked digest.
- `git diff --check` passed before the final repository-wide gates.

The ordered pass removes the largest safe exact hotspot exposed by this assembly, but it does not meet the `2x` WASM north star. Further progress requires a broader exact surface-evaluation and projection design rather than relaxing topology, tolerances, sampling, or deterministic arithmetic.
