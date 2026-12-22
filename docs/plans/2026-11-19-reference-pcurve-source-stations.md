# Source stations for projected B-spline trims

The curve sampler counts a principal knot interval whenever its upper knot is greater than the first trim parameter and its lower knot is less than the last. The reference sampler starts with 23 source stations and adds 22 until the total covers the interval count multiplied by (degree + 1). Every station uses the original spatial curve interval, including its exact endpoints.

The JavaScript line fitting and interpolated-pcurve branches share this count. The direct reference regression moves a cubic trim through an interior knot in several translated, scaled, rational and reversed geometries. A trim beginning two ten-trillionths below the knot intersects six intervals. The sampler generates 45 stations and 47 control points. At the knot and immediately above it, the sampler generates 23 stations and 25 control points. The test compares every station parameter and every pcurve pole.
