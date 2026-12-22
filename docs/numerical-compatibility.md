# Numerical compatibility and notices

The importer uses IEEE 754 binary64 values for elementary functions. Version 0.0.91 targets the
rounding of version 0.0.89 (commit `3905cb00`). A difference in the last bit of an angle or root
can change which side of a trim boundary contains a point. That can change the mesh and triangle
indices even when both estimates are within one representable step of the exact result.

## Why the notices are present

Version 0.0.90 introduced new function implementations and generated tables. Independently fitted
polynomials gave different results for some inputs. The first comparison of 5.1 million angles
found 9,825 tangent differences of one binary64 step. A separate set of 2,844,611 power evaluations
found 207 such differences. Version 0.0.91 restores the coefficients and intermediate rounding
needed to reproduce the earlier results. This is why the Arm MIT text and the Sun tangent notice
returned. The [project license](../LICENSE.md) remains GPL-3.0-or-later.

| Calculation | Material retained from the math routines distributed with musl | Where to find it |
| --- | --- | --- |
| Natural logarithm | Arm's cell and near-one correction coefficients and evaluation order | [Logarithm](../src/brep/surfaces/analytic/numeric/logarithm.mjs) |
| Real powers | Arm's six higher-order coefficients and the rounding of the split product | [Power](../src/brep/surfaces/analytic/numeric/power.mjs) |
| Exponential | Arm's four polynomial coefficients and the choice of cell at a tie | [Scale and coefficients](../src/brep/surfaces/analytic/numeric/exponential-data.mjs) and [evaluation](../src/brep/surfaces/analytic/numeric/binary-exponential.mjs) |
| Exponential minus one, hyperbolic sine and cosine | Sun's five correction terms, rescaled by exact powers of two | [Hyperbolic coefficient conversion](../tools/math/hyperbolic.mjs) |
| Sine, cosine, tangent and inverse angles | Sun's polynomial and rational coefficients, including the tangent reflection boundary | [Circular coefficients and notices](../src/brep/surfaces/analytic/numeric/circular-coefficients.mjs) |

The [Arm MIT text](../LICENSES/MIT.txt) and Sun permission statements cover the retained material.
The [bundle builder](../tools/build-src.mjs) puts the notices in the entry module, worker and
shared chunk so each file carries them after minification. The [notice index](../NOTICE.md)
and the applicable license files also ship in the npm archive. No external math library is
loaded at runtime.

## What the project generates

- The [logarithm generator](../tools/math/logarithm.mjs) searches 128 intervals for reciprocals
  that meet the error bounds of the subtraction and the logarithm grid. Each row contains a
  reciprocal, its negative logarithm and the two parts of its center.
- The [power generator](../tools/math/power.mjs) calculates 128 reciprocal centers and splits
  each negative logarithm into a leading value and a residual.
- The [exponential generator](../tools/math/exponential.mjs) takes seven square roots of two
  and builds the 128 scales and their errors. It also splits the reduction step.
- The [angle](../tools/math/trigonometry.mjs) and [rotation](../tools/math/arctangent.mjs)
  generators compute the split angles. The [large-angle reducer](../src/brep/surfaces/analytic/numeric/large-angle-reduction.mjs)
  derives the reciprocal of π on first use.

Changing the order of addition, rounding the intermediate product too soon or using a different
tie rule can change the last bit even with identical table entries. Regenerate the data from
the formulas and check the results before changing a coefficient or removing its notice.

## Accuracy and compatibility checks

The [logarithm tests](../test/src/mesh/logarithm-accuracy.test.mjs) keep two sets of expected
values. One is rounded from an independent 85-digit calculation. The other records the exact
0.0.89 output. For example, at `795 / 1024` the closest binary64 logarithm is
`-0.25312969094512117` and the geometry calculation returns `-0.2531296909451212`. The two
numbers are adjacent. Both checks are exact for their respective calculation.

The [accuracy tests](../test/src/mesh/elementary-accuracy.test.mjs) also check exceptional
inputs, underflow, overflow and signed zero. Separate regression tests cover
[trigonometric reduction](../test/src/mesh/trigonometry-rounding.test.mjs),
[exponential rounding](../test/src/mesh/exponential-runtime-parity.test.mjs) and
[real powers](../test/src/mesh/reference-power-runtime-parity.test.mjs).

For version 0.0.91, a deterministic comparison against 0.0.89 covered 1,911,500 input pairs.
The inputs included neighbors of trigonometric poles, signed zeros, subnormal numbers,
infinities and values near overflow. All 33,284,800 scalar results matched using `Object.is`,
which distinguishes the signs of zero and treats two NaNs as equal. This count includes both
outputs of each paired sine and cosine calculation and all three parts of each large-angle
reduction. The comparison sampled the binary64 range. It did not exhaust every possible input.

All 144 geometry digests matched the stored results across 48 STEP scenes and three parameter
sets per scene.

Run these commands from a checkout with the [comparison builds](source-layout.md#comparison-builds)
available to regenerate the tables, run the tests and compare the geometry digests.

```sh
npm run generate:elementary
npm run build:src
npm test
mkdir -p output
npm run perf:digest -- compute --out output/digests.json
npm run perf:digest -- compare tools/perf/reference-digests.json output/digests.json
```
