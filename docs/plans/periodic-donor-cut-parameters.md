# Reusing cut parameters on periodic faces

When a grid line crosses a wire, the splitter intersects each edge's stored 2D curve (pcurve) over its active interval. The face records the resulting edge replacements so that later faces sharing the same physical edge can apply them. The physical edge alone cannot identify the intersection parameters. A later face can use a different seam, pcurve or copied interval.

During a private STEP transfer, [the cylinder splitter](../../src/mesh/sampler/cylinder/periodic-spline-cuts.mjs) retains the ordered intersection parameters on the repaired wire entry that supplied them. Each receiving face clips those parameters to its own interval, applies its current vertex tolerances and computes the shared 3D point in working units. The records expire with the geometry scope. Caller-owned jobs and evaluations with curve diagnostics compute the intersections directly.

The [regression test](../../test/src/mesh/reference-periodic-donor-parameters.test.mjs) uses two cylinders sharing a tilted ellipse. It checks the interior parameters against the first wire-splitting trace and compares the resulting coordinates with the stored topological vertices. Cases include reversed face order, independently mutable results, a narrower trim, a rotated model and three length units.

In the STEP Tools `nasty_cheese.stp` import, 4,768 of 7,501 queries revisited the same repaired entry, seam and interval.
