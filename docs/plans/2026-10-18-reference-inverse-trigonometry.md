# Reference toroidal inverse-angle arithmetic

The first pure torus projection divergence was the final `acos` call in signed angle about a reference direction, after the local point, U, direction normalization, cosine, and sine had been reproduced. For the same cosine input, the JS engine returned the neighboring binary64 value instead of the reference WASM result.

Torus parameter recovery constructs its radial directions and calls signed angle about a reference direction; the latter selects `acos` or `asin` based on the reference 45-degree threshold. These functions come from the musl libm bundled with Emscripten. The new `reference-inverse-trigonometry.mjs` ports those implementations' rational kernels, range branches, compensated square roots, and operation grouping. It preserves their original Sun Microsystems permission notice. The toroidal projection helper now calls those reference-compatible inverse functions without changing its geometric algorithm, angle normalization, or branch threshold.

The exact regression failed before the change and passes afterward. Reference-oracle validation covers 240 arbitrary points on three ring/spindle supports and 180 additional quadrant, near-seam, translated, and cyclic-placement samples. Every U and V comparison is exact; no tolerance was introduced. These pure projection results do not by themselves establish complete torus triangulation parity.

Reference sources: analytic surface evaluation, unit direction, and Emscripten's `system/lib/libc/musl/src/math/acos.c` and `asin.c`.

The shared `directionAngleWithReference` used by analytic circle extrema and line-revolution projection now uses the same inverse helpers. A separate failing-first direction regression reproduces the reference discrepancy without going through the torus JS projection implementation; a meridian/circle equivalence regression and the existing circle seam and line-revolution controls also pass. Two independently written ports were reconciled over 200,014 binary64 inputs, including branch endpoints, signed zero, subnormals, and nonfinite values, with identical results.
