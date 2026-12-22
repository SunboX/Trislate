# Private B-spline interior point evaluation

The 3D and 2D curve evaluators choose their boundary path before using the retained B-spline cache. The JavaScript generic point evaluator also supports clamped endpoint poles, periodic normalization, foreign descriptors and fallback interpolation. Its endpoint helper inspects the first and last knot slices even when a numeric parameter is strictly inside the retained domain.

The internal topology producers now create a separate point evaluator for private, nonperiodic B-spline data during freshly parsed serial STEP meshing. For a finite retained interval and a numeric parameter strictly inside it, neither endpoint pole rule can apply. The evaluator retains the immutable degree, knot array and previous prepared polynomial entry for that adaptor lifetime, then enters the existing point evaluation polynomial implementation. This avoids repeating outer preparation, endpoint scans, representation checks and cache-record setup. It does not change coefficient construction, knot-span selection, ordered Horner operations or rational division. It adds no point-result cache, approximation, sample reduction or meshing quota.

The ordinary `evaluateBsplineCurvePoint` signature and body remain unchanged. Periodic curves, parameter-periodic representations, interval endpoints, extrapolation and unsupported data delegate to the producer's complete evaluation path. The reference planar and stored-pcurve producers use the existing reference adaptor fallback, including extrapolation; see [reference pcurve parity and sampling](2026-11-06-reference-pcurve-parity-and-sampling.md). The rational derivative conversion helper was moved unchanged into its own module so the main curve module stays under 1,000 lines.

## Private input lifetime

The serial byte-input mesh call creates an opaque input token. A producer can capture it only while that scope is active and its source geometry is registered as a read-only STEP descriptor. Working 3D curves and planar pcurves use their source curve's provenance; the B-spline wire intersection adaptor uses its owning support's provenance. No model name, identifier, coordinate pattern or topology fingerprint participates.

The evaluator checks token identity on every call. Completion or temporary suspension invalidates its fast path before any private geometry is read. Its original callback then supplies the complete ordinary dispatch. A later import creates a different token. The existing validation scope API reexports the same operations from a shared B-rep scope module, keeping its independent surface-adaptor behavior.

Custom mesh runners explicitly suspend the private scope, including reentrant calls from a serial import's progress callback. Their mutable jobs retain the ordinary point path. Tokens are held only in internal closures; they are not serialized into jobs, pcurves or public mesh output. A caller-supplied Boolean or an unrelated object cannot activate the private path.

## Evaluation stages in the comparison build

- The 3D curve evaluator computes positions locally at trim boundaries and uses the cached B-spline polynomial elsewhere.
- The 2D curve adaptor applies the same selection when evaluating pcurves.
- The B-spline cache retains the span normalization. Point evaluation preserves the order of the polynomial operations and the final division by the weight for rational curves.

## Evidence

The live compiled-reference audit covers 108 code-owned curve variants and 5,292 point evaluations: degrees 1, 2, 3, 5 and 7; rational and polynomial curves; repeated knots; shifted domains; working-unit scales; reversed walks; and exact/adjacent knot parameters. Another 540 endpoint, extrapolation and nonfinite queries retain the ordinary fallback. Tests also cover independent XYZ results, foreign reads, opaque token identity, suspension, expiry and captured evaluators in a later import. Regression tests for periodic positions and their first two derivatives also pass, as do the surface-validation lifetime tests.

Complete custom-runner output and getter counts match the previous implementation for the small and large timing inputs. This checks both ordinary asynchronous jobs and reentrant runner dispatch. Acceptance uses the complete raw browser matrix, real workers, both repository test scripts, all eight galleries and unchanged frozen inputs.

The initial balanced 26-round browser measurement uses eight warm-up rounds and 18 measured pairs. Mean LQFP64 import time was 4168.611 ms for the pinned previous implementation and 3984.311 ms for the candidate, a paired mean reduction of 184.300 ms (4.42%). The bootstrap 95% interval was 94.717-274.100 ms. The paired median reduction was 99.4 ms, with an interval of 26.8-388.7 ms. The same cohort's WASM mean was 1388.089 ms. After two warm-up rounds, the 24-pair mean reduction was 178.175 ms, with an interval of 96.658-260.242 ms.

An earlier point-path shortcut did not confirm its initial positive timing in an independent browser repeat or CPU diagnostic and was rejected. The retained-representation version is measured separately below, including independent confirmation and secondary-model timings. These are warm import durations, excluding engine initialization, queue wait and rendering. Every measured result has the same complete signed-zero-sensitive reference CAD digest. WASM speed has not been reached.

The independent 34-round, two-engine browser repeat confirms the retained-representation candidate. After eight warm-up rounds, its 26 measured pairs average 4000.296 ms for the pinned previous implementation and 3810.215 ms for the candidate. The paired mean reduction is 190.081 ms (4.75%), with a bootstrap 95% interval of 128.654-251.108 ms. The paired median reduction is 235.75 ms, with an interval of 37.3-317.9 ms. Production-first and candidate-first mean gains are 189.969 and 190.192 ms respectively; all thirteen adjacent balanced blocks are positive. After two warm-up rounds, the 32-pair mean reduction is 178.55 ms, with an interval of 124.331-232.15 ms.

The same repeat's primary secondary-model windows show no clear changes: 0603 averages 88.448 versus 87.640 ms (40 pairs; gain interval -0.410 to 2.007 ms), and rear averages 7546.062 versus 7508.150 ms (eight pairs; gain interval -197.188 to 275.663 ms). Every complete reference CAD digest agrees, and all 11,267 frozen inputs remain unchanged after each model. The additional same-thread timing is described below.

A separate 26-round browser diagnostic loads both JavaScript builds and the unchanged WASM engine on one classic worker thread. After initialization and input fetch, all engines consume the same bytes sequentially in six balanced permutations. With eight warm-up rounds, the 18 measured pairs average 3986.594 ms for the previous implementation, 3753.956 ms for the candidate and 1387.956 ms for WASM. The paired mean reduction is 232.639 ms, with a 95% interval of 159.528-301.878 ms. The median reduction is 257.75 ms, with an interval of 151.55-337.55 ms. All reference digests and 11,273 frozen inputs agree. This additional diagnostic supports the independent separate-worker repeat; it does not replace that measurement or full parity acceptance. The candidate remains roughly 2.7 times the reference warm-import duration in this cohort.
