# Shared JavaScript helpers

The duplication cleanup centralizes identical implementations in `src/`:

- `brep/vector3-utils.mjs` owns dependency-free addition, subtraction, scaling, dot products,
  cross products and zero-safe normalization. Existing modules retain their exported names.
- Curve cache evaluation reuses span lookup, local knot windows and Bohm conversion from
  `brep/surfaces/analytic-surfaces/bspline-primitives/surface-evaluation-polynomials.mjs`.
- `mesh/surface-sampler/pcurve-endpoint-utils.mjs` owns sample cloning, two-edge junction
  ownership and stored B-spline endpoint/domain lookup. Both wire-healing callers retain
  their existing exports.

Only equivalent operations share implementations. Arithmetic order stays unchanged; reference
normalization variants, curve/surface derivative limits, endpoint bending and junction tolerance
policies remain with their respective callers. Geometry helpers should import the dependency-free
vector module directly instead of pulling in the curve/surface evaluation graph for basic arithmetic.

Acceptance requires the `src` suite, including existing curve-cache and pcurve-bending tests,
and regression coverage for junction ownership, metadata retention and source-sample isolation
through both existing wire APIs. No public importer behavior or package version changes are intended.
