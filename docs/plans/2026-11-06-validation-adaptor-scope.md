# Validation-local B-spline surface adaptors

Each edge parameter check constructs an independent surface evaluator, a 2D curve evaluator and a curve-on-surface evaluator for each validation. The error estimate then compares both curves at 23 weighted parameters. The previous JavaScript validation called the surface evaluator without a local context, reconstructing a polynomial coefficient block for every sample.

For freshly parsed serial STEP geometry, the internal topology producer now supplies a fresh point-only surface context for that validation. It uses the existing reference cache-validity/span-selection algorithm and retains exact polynomial blocks for the resolved span pair. The geometry, knot spans, parameter normalization, ordered Horner arithmetic, weighted sample parameters and maximum-distance calculation remain the same. Coefficient retention avoids repeated pure construction, including when reference cache validity selects the same span again.

The point-only context has no basis, derivative, projection or iso caches. Its polynomial retention limit is the general evaluator's existing 256-entry scratch policy; this controls storage only and never prescribes geometry or sample counts. Surface identity, span history and polynomial state belong to one validation. Returned XYZ arrays remain independent. The explicit context does not replace or mutate an outer surface evaluator.

Only the public byte-input serial import branch establishes the private-input capability. Runtime progress exposes counts and face identifiers, not geometry. Custom asynchronous mesh runners receive mutable jobs, so their preparation and dispatch explicitly suspend that capability, including when invoked reentrantly from another serial import's progress callback. The synchronous capability is restored with `finally` and never retained across an `await`. Foreign helper calls and callbacks keep the existing four-argument validation path, without extra option getter reads. Evaluator tracing also retains the ordinary path.

## Validation stages in the comparison build

- The parameter check uses independent surface and pcurve evaluators.
- The validator samples the ordered weighted parameters and measures point distances.
- The maximum distance calculation scales the tolerance by 1.00001.
- The B-spline surface cache constructs the span polynomial and preserves the order of point evaluation.

Acceptance covers live compiled-reference cached surface points, complete reference validation tolerances, rational and nonrational supports, repeated knots, periodicity, reversed UV walks, shifted domains and extrapolation; independent returned arrays; foreign callbacks/getters; scope exceptions; diagnostic bypass; reentrant custom runners; full browser numeric comparisons and real workers; and both repository suites. Timing claims require balanced whole-import measurements and unchanged frozen inputs. Engine loading and rendering are excluded from warm-import timing.

## Measured import performance

Two independent balanced browser measurements used the same byte-identical candidate bundle and complete matching CAD digests. The independent repeat declared paired whole-import mean as its primary statistic before measurement, with eight warm-up rounds. Its 26 measured LQFP64 pairs averaged 4509.735 ms for the previous production and 4370.619 ms for the candidate: a 139.115 ms (3.08%) paired mean reduction, with a bootstrap 95% interval of 35.508 to 239.385 ms. The paired median reduction was 189.1 ms, with an interval of -40.85 to 354.1 ms; individual timings remain noisy.

The earlier 30-pair three-engine cohort had medians of 4286.45 ms for production, 4203.70 ms for this candidate, and 1392.05 ms for WASM. Its paired mean reduction was 136.827 ms; the median interval crossed zero. The full-size general context prototype also had an inconclusive median result and was replaced by the compact point-only context before these candidate measurements. These separate results are retained rather than combining their raw timings. A post-hoc order diagnostic found a substantial first-engine advantage: mean gains were -101.231 ms in 13 production-first rounds and +379.462 ms in 13 candidate-first rounds. Equal representation cancels that order effect in the declared primary mean. All 13 adjacent balanced two-round blocks favored the candidate; their post-hoc bootstrap interval was +107.408 to +169.850 ms. This diagnostic supplements the primary interval above and does not replace it.

The repeat's secondary checks showed no statistically clear change for 0603 (40 measured pairs after eight warm-ups, paired mean -1.143 ms, interval -2.878 to 0.590 ms) or the larger rear model (eight pairs, paired mean -38.225 ms, interval -200.575 to 131.800 ms). These names identify validation inputs only; no production rule uses a model name, fixture signature or target mesh count.

These are warm importer durations. They exclude engine initialization, queue wait and rendering. WASM speed has not been reached; the remaining LQFP64 gap is substantial.

## Verification status

The isolated candidate passed 768 live reference validation cases (17,664 raw surface points and actual edge validation tolerances), full-output custom-runner comparisons and getter-order checks, independent returned-point checks, trace bypass and scope restoration. All 2,097 browser comparisons (233 models and nine settings) and all 121 real-worker cases passed with exact reference output. All 9,752 frozen inputs were unchanged after the audits. Production integration uses a byte-identical build. Both repository suites and all eight production galleries are required before accepting the change.
