# Reference planar curve projection

The planar wire intersection code refines tangent-zone endpoints with
a local search for the closest point on the curve. This search solves a scalar root problem
over the entire adaptor domain in a single pass. Searching each continuity interval separately
can select a different root.

## Reference behavior retained

- The curve parameter locator orders the requested bounds, clips them using its epsilon
  comparisons, and samples every lattice point except the last. Equal distances
  retain the earlier sample.
- A one-variable nonlinear solver refines the scalar root.
  Newton and gradient direction selection, domain clipping, repeated descent,
  quadratic direction interpolation, Brent minimization, convergence history,
  and failed-root status now follow that scalar path. The existing two-variable
  surface root helper is unchanged.
- The curve orthogonality function normalizes the distance derivative by tangent magnitude.
  Its eleven-point tolerance search, local recovery of derivatives of orders 2 and 3, three-point tangent
  fallback, and separate three-point scalar-derivative fallback are retained.
  Failed value evaluations return the original locator seed through the reference
  caller, rather than searching an unrelated knot interval.
- The parameter returned by the extrema function follows its retained evaluation
  state, as required by root state capture ordering.

Two evaluator differences were exposed by these reference comparisons. Requested
third derivatives previously returned zeros; the curve polynomial, local Bohm,
and rational quotient paths now calculate the third derivative. Rational point evaluation also needs its own
reference arithmetic: clamped endpoints run B-spline evaluation before division, and
cached interior points divide directly by the weight. The first three derivatives retain the
reciprocal multiplication used by rational polynomial differentiation.

## Oracle and verification

The diagnostic WASM binding `TracePlanarCurveProjection` constructs arbitrary
polynomial or rational 2D B-splines. It calls the compiled reference locator,
projection, and local extrema classes without copying their algorithms. Optional
sample parameters expose point evaluation, first derivative, second derivative, the local derivative of order 3, and the scalar function and derivative evaluations.
The diagnostic additions do not alter the checked-in `dist` module.

`test/src/mesh/reference-curve-intersection-projection.test.mjs` compares:

- Twelve targeted cases covering reversed bounds, failed local refinements,
  competing minima, singular tangents, and constant rational spans.
- Exact reference point evaluation, the local derivative of order 3, and scalar function and derivative values at sixteen generated curve samples.
- Exact projected parameters for 2,500 deterministic generated linear, quadratic,
  cubic, and rational curves, including C0 knots and reversed initial ranges.

All 2,512 projected parameters match the diagnostic WASM bit-for-bit. The existing
reference intersection regression retains its four actual point/tangency events.
The focused cache, projection, evaluation-context, intersection, and shared-edge
tests pass. These checks establish this projection/evaluation behavior; they do
not establish complete parity across either compare gallery.

The comparison covers projection onto a 2D curve, local 2D distance minimization,
parameter location, curve orthogonality, scalar and nonlinear root solving,
Brent minimization, B-spline span caching and arithmetic, and polynomial evaluation.
