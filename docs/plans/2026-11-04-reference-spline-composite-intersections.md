# Planar spline intersection intervals and endpoints

The intersector splits a composite curve into
C1 intervals before invoking the planar intersector. It clips those intervals
to the requested domains, processes them in reference order, remaps interval-local
endpoint positions against the full adaptor, and joins compatible overlap
segments as it combines the results.

Each polyline intersection invocation computes polygon intersections and
then checks four ordered pairs of domain endpoints.
The endpoint occupancy mask is captured before those checks, and transition
tangents come from the original endpoint pair. Different endpoint pairs can
therefore retain the same parameters with different transitions. The intersector also
uses the larger interval to choose a tangent-zone projection side when both
points are endpoints, even when one is a start and the other is an end.

These details affect intersecting wire repair, which
only processes point intersections when the reference intersector reports fewer
than three. Omitting retained endpoints or joining segments differently can
change physical splits, later wire classification, and triangulation.

For periodic B-splines, both the 2D sample count and the knot count use
only the knots of the compact basis. The JavaScript evaluation knot vector includes
periodic wings, which must not increase the polygon or point-locator sample
count. The compact count is derived from the periodic curve's reference domain.

Reference-backed validation should cover different C1 knot boundaries, trims,
orientations, rational and periodic curves, overlap segments, transitions,
complete mesh buffers, browser workers, and observable custom runners. Gallery
results and sampled numeric comparisons do not prove all inputs match the comparison build.

A line and a polynomial B-spline use the conic/parametric intersection
branch when the current bounded solver supports that input. Unsupported
rational, periodic, nonmonotone or tangential line cases retain the existing
general fallback; further reference conic-root coverage remains work in progress.
