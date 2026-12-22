# Reference circular fallback sampling

## First divergence and reference algorithm

A nonretained quarter-circle fallback returned nine points for an explicit
linear deflection of 0.06 and angular deflection of 1.5; the checked-in WASM
boundary retained eight. A fitted angular band forced at least eight segments
instead of following the reference circular curve walk.

Curve tessellation setup halves the edge's linear and angular deflection
before calling tangential deflection sampling. Circular arc sampling derives its step
from the radius and those tolerances, takes the ceiling of interval/step,
limits it to one million segments and applies the reference minimum of four
points. It then advances the parameter accumulator by the resolved step.
None of those decisions use the host wire's edge or line counts, a rail-length
ratio, a fitted angular bucket or an observed desired vertex count.

## Replacement

The nonretained circular branch now uses the same reference oriented interval and
curve-level deflection walk as transferred circular edges. Reference periodic
missing-seam repair supplies real replacement intervals; spherical and B-spline
pcurve midpoint checks retain their geometric refinement stages. Shared edge
polygons require retained curve parameters rather than a prescribed count.
The reference closing interval is preserved for a topologically closed circle.

The superseded sweep selectors, segment floors and their private helper tree
were deleted. The baseline four-edge seam entry now delegates the actual periodic
replacement-interval sampler without a wire-count or angular-span gate. Its
external caller remains compatible with that general interval contract.

The separate cone-companion extra-segment flag was also deleted. Its circular
rail caller now consumes the actual reference sampled edge chain, including real
owner-induced cuts, instead of resampling a fitted sweep with one extra segment.
The unused companion-layout and mixed-axis sweep selectors were removed.

## Scoped verification

- The new reference-circle-fallback-budget regression demonstrates the original
  quarter-circle discrepancy before replacement.
- Reference comparisons vary connector subdivision, short and major arc ranges,
  reversed curve senses and planar/cylindrical/conical/spherical analytic owner
  frames. Closed-circle controls retain both endpoints of the reference interval.
- Complete reference public graph comparisons accompany the synthetic controls.
- Existing circular sphere-healer, torus rendered-connectivity and conical
  Shared-circle seam tests pass at their default and changed parameters,
  including reference output-unit conversion.

The final focused neighboring reference suite passed 27 tests. Separate weldment,
rear-circle-parameter and reference periodic seam controls passed 15 tests. The
new shared cylinder/cone fixture also preserves the complete public reference graph
under scale and placement changes. These are scoped checks; the consolidated
suite and both complete comparison galleries remain separate acceptance evidence
for the overall parity task.
