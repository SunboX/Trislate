# Reference B-spline adaptor span chronology

## First divergence

At an immediately adjacent representable value below an interior knot, the reference adaptor can retain the preceding span while a fresh B-spline curve evaluation knot lookup selects the following span. Those polynomial representations describe the same curve, but their floating-point operation sequences differ. Replacing the reference cached evaluation with a fresh lookup can change the returned point and a subsequent projection-distance decision.

The reference history diagnostic evaluates ordered first derivative, second derivative and point evaluation calls on a newly constructed 3D curve evaluator. Histories arriving from opposite sides of one knot reproduce the two different reference point values. Local projection and geometric analysis fallback sampling were independently traced to distinguish the first arithmetic divergence from a later root or distance result.

## Reference rules

- The span validity test computes the offset from the cached span start and compares it against the span length, with first/last-span extrapolation exceptions.
- For the next knot, compare the absolute difference between the offset and span length with the binary64 spacing at the smaller of the absolute parameter and the absolute upper bound. Computing an algebraically equivalent absolute-knot difference changes rounding.
- At exact trim endpoints the 3D evaluator computes the position and the requested derivatives locally, leaving the cached interior polynomial unchanged.
- Local curve distance search evaluates the initial interval bounds only after its first root attempt fails. Eager side probes alter subsequent adaptor history.
- The projection solver shares its adaptor through the initial segment scan, local extremum attempt, and later segment scans.

## Ownership

The retained span belongs to a single synchronous projection/adaptor operation. Independent operations on the same curve receive separate state; previously prepared immutable polynomial coefficients remain independently reusable. Ordinary point/derivative calls that do not supply adaptor state retain their existing evaluation contract. No model identifier, pole-count combination, fitted threshold, prescribed output count, or coordinate template selects this behavior.

## Verification

- 36,600 local projection cases match the reference diagnostic, including narrowed ranges, repeated knots, rational curves, periodic curves and zero-width searches.
- The comparison matched 19,200 ordered evaluations of points and their first two derivatives, plus 12,800 periodic extrapolations. A separate 12,800-evaluation interleaved-adaptor audit confirms independent state on shared curves.
- Full curve projection comparisons match in 10,000 near-knot cases, 5,999 ordinary cases with reference minima, and 4,800 periodic cases. One additional ordinary input has no reference minimum and is excluded from the minimum comparison.
- The default 233-model gallery and all 2,097 browser comparisons across nine parameter settings match WASM exactly, including signed zero, metadata and connectivity. Nine real-worker cases also match.
- Eight focused regressions pass the correction and fail the preceding implementation. Their integer-pole examples and deterministic generated projection cases are code-owned synthetic data.
- The public custom-runner audit preserves complete output and 4,366 curve-type reads across 200 attached edges.

The 48-round measured, order-balanced 0603 benchmark gives median warm imports of 91.55 ms before this correction, 90.90 ms after it, and 33.65 ms for WASM. The paired median is 0.75 ms slower for the candidate, with 22 of 48 candidate wins. This does not establish a speed improvement. These are warm import times; worker transport and viewer rendering are separate costs.

Run the production source and consolidated suites after integration against frozen inputs. The independently investigated branching-wire stage-order and bounding algorithms are outside this change.
