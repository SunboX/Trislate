# Projection module boundaries

The repository line-count test reported 47 oversized `.mjs` files before this bounded cleanup. Two settled utility modules were split by responsibility without changing their numerical algorithms, public exports, or the test's 1,000-line limit.

| Module | Responsibility | Lines after extraction |
| --- | --- | --- |
| `bspline-primitives/surface-projection.mjs` | Surface projection orchestration, Newton refinement, and existing public exports | 970 |
| `bspline-primitives/reference-bspline-curve-projection.mjs` | Reference curve extrema, stationary-distance roots, and curve parameter resolution | 757 |
| `bspline-primitives/surface-iso-curve-projection.mjs` | Surface iso construction, projection, and reference iso fallback | 682 |
| `bspline-primitives/surface-projection-resolution.mjs` | Surface derivative bounds, parameter resolution, and UV boundary snapping | 402 |
| `surface-sampler/planar-geometry-utils.mjs` | Planar polygon geometry and existing public exports | 884 |
| `surface-sampler/periodic-uv-coordinates.mjs` | Periodic coordinate unwrapping, span minimization, and normalization | 127 |

All 47 documented projection function bodies and the four periodic helper bodies were preserved exactly; previously private functions only gained exports where another extracted module needs them. Each weak cache remains owned by one module. Existing callers continue importing from the original entry modules. The performance source-inspection test follows the relocated iso implementation while retaining all its assertions.

Public importer loading passed. The projection, evaluation-context, performance, and planar utility suites passed 77 of 78 tests. The remaining opposed-bound endpoint-seed assertion produces `-1.202109158743303e-17` where it expects zero; a read-only loader using both pre-extraction modules reproduced the identical failure. All nine stored-pcurve and circular-cap reference comparisons passed after extraction, including default, coarse, fine, and translated cases.

The endpoint-seed assertion was subsequently checked against a code-owned bilinear square whose split boundary uses opposed quadratic curve bases. The reference line projector produces exactly `[0.5, -1.202109158743303e-17]` at the shared endpoint. The pcurve approximation step stores that raw result in its endpoint cache, and the next edge's continuation receives the same value. The corrected test compares the JavaScript seed directly with the compiled reference trace's generated pcurve endpoint, without rounding or relaxed tolerance. The six cache tests now live in `stored-pcurve-projection-cache.test.mjs`; the original utility suite is 679 lines. All 26 tests across those two suites pass.

Further mechanical extraction separates STEP B-spline descriptors from curve evaluation, and separates surface basis caches and reference polynomial evaluation from the tensor-product evaluator. All 61 numerical function bodies are unchanged. Two existing undocumented entry functions gained JSDoc. Public exports remain available from the original files.

| Module | Responsibility | Lines |
| --- | --- | --- |
| `curve-and-descriptors.mjs` | Curve point and derivative evaluation, existing public exports | 945 |
| `step-bspline-descriptors.mjs` | STEP curve, surface, knot, and extrusion descriptors | 351 |
| `surface-evaluation.mjs` | Tensor-product point/derivative evaluation, existing public exports | 599 |
| `surface-evaluation-basis-cache.mjs` | Parameter normalization and shared exact basis caches | 225 |
| `surface-evaluation-cache.mjs` | Reference cached position and first two derivatives and local derivative evaluation | 702 |
| `surface-evaluation-polynomials.mjs` | Reference knot-span, Bohm, and polynomial arithmetic | 333 |

All 58 focused projection, basis-cache, prepared-grid, and performance tests pass after this extraction. Ten reference descriptor, derivative, normal-knot-side, and stored-pcurve tests also pass. Source-inspection tests follow the relocated basis cache and retain their assertions.

The complete file-count check still reports 45 oversized files in other scopes. No threshold, allowlist, or source-policy exception was added.
