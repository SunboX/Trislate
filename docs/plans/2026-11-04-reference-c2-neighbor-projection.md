# Reference C2 neighbor search

To minimize the distance to the curve, the solver takes the C2 intervals from the full curve adaptor and clips each interval to the independently supplied local search range. It searches the interval containing the seed, then tries neighbors to the right and left. The loop checks both previous interval cursors before starting another offset, including cursors for clipped empty intervals. Once either cursor is outside the adaptor interval array, it stops rather than continuing along the remaining side.

When a seed lies at the upper search bound, no half-open interval contains it. The solver still attempts the final adaptor interval after clipping, even if the resulting bounds are reversed. The nonlinear solver handles that initial seed using ordered lower-then-upper checks. Reproducing both steps avoids returning an extremum that the comparison build would not find, while retaining roots that reference does find with a narrowed range.

Generated regression cases cover both equal and narrowed ranges. Direct reference diagnostics also exercise periodic and nonperiodic splines, repeated knots, rational weights, seeds at bounds, different scales, and tolerances.
