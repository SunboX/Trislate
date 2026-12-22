# Reference pcurve extrapolation and periodic wire sampling

The 2D adaptor must evaluate the requested parameter without clamping it to the underlying B-spline domain. The 2D polygon sampler accumulates its uniform lattice with `u += du`; rounding can put the last sample just beyond the endpoint. The previous planar and stored-pcurve producers called the generic clamped point helper. The 2D curve evaluator selects exact trim endpoints through local position evaluation and evaluates other parameters through its B-spline cache, including extrapolation.

The corrected producers preserve explicit boundary selection and use the existing reference adaptor evaluator for the complete fallback. Their derivative callbacks likewise disable basis-domain clamping and pass the retained adaptor bounds, selecting reference local second derivative evaluation at exact boundaries. Position and second-derivative evaluations convert rational coordinates independently. Their positions can therefore differ by one unit in the last place. The private interior evaluator can decline a query by returning null. The ordinary public point helper and its clamping contract remain unchanged. No parameter is nudged or rounded, and no tolerance was fitted to a sample.

## Reference wire sampling

The wire sampler starts with the same count as the curve intersector. For a B-spline it multiplies the number of distinct knots in the basis interval by the degree and limits the result to between two and 300. It then quadruples counts greater than two. Its interior parameters use `first + step * i`; the final parameter is exactly `last`. The signed area calculation reverses each reversed edge's point sequence before adding cross terms and the closing segment.

The previous JavaScript wire-area implementation counted all distinct expanded evaluation knots. Periodic curves have additional knots outside the compact basis interval, so this increased their sample count. The existing reference-derived compact-knot helper now supplies the count. Reference diagnostics confirm, for example, base counts 6, 12, 30 and 56 for varied periodic degrees 2, 3, 5 and 7, where the expanded vectors previously produced 14, 30, 80 and 154.

## Operations checked in the comparison build

- The initial 2D polygon accumulates parameter increments and measures midpoint deflection.
- The curve evaluator uses a local position at an exact boundary and the cached polynomial elsewhere. The second derivative uses the same boundary test without clamping.
- Knot count, degree and sample bounds determine the base count. The intersector can request this count over the entire domain.
- The sampler obtains the 2D trim bounds and selects parameters. Signed area depends on traversal direction, reversal and the order of the cross terms.

## Verification

The compiled-reference point evaluation audits cover 120 varied polynomial, rational and periodic curves, with repeated knots, shifted domains, unit scales, forward/reversed parameter walks, accumulated lattices, endpoint neighbors, and narrow/extended adaptor bounds. The expanded regression also transfers minimal code-owned STEP supports through the actual planar producer, then compares point evaluation and complete first and second derivatives tuples against the existing reference 2D diagnostic, including periodic evaluation-wing parameters. The direct and transferred regressions cover more than 700,000 point evaluation queries plus the corresponding derivative checks. A separate sampling regression checks actual reference sample counts, every requested parameter, reference point evaluation cross terms, ordinary/private orientation and the 300-point cap. Foreign mutable getters, private input lifetimes and complete custom-runner outputs are checked separately.

The final patch contains reference correctness fixes. An initial polygon-retention prototype and an additional compiled wire-orientation evaluator were measured separately and discarded because their speed improvements did not confirm. Existing accepted private curve evaluation remains in place.

A balanced same-browser-thread comparison measures the selected correctness-only implementation at 3783.272 ms and unchanged reference WASM at 1390.378 ms, after eight warmups and eighteen measured rounds. Every successful import has the same complete signed-zero-sensitive reference CAD digest. These are warm-import durations, excluding startup, fetching, queueing, hashing and rendering. WASM remains about 2.7 times faster. No additional LQFP64 speed gain is claimed for this correctness patch.

The selected immutable runtime passed 2,097 full output comparisons across 233 gallery models and nine parameter configurations, plus 121 real-worker cases. Positions, normals, connectivity, hierarchy and metadata agree exactly, including signed zero. All 13,716 frozen inputs remained unchanged after each audit shard and worker family. Repository suites and the actual gallery checks verify the installed build separately.
