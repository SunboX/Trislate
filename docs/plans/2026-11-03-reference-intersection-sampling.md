# Reference intersection polygon sampling

To set the sample count, the intersector multiplies the number of B-spline knots
and the degree as integers, then scales that product by the trimmed domain
fraction and truncates it. JavaScript must preserve this operation order: a
fraction such as one third can round differently when the multiplications are
associated in the opposite order, changing the resulting polygon and its
intersections.

Generated straight B-splines with different knot counts and trim intervals
compare the JavaScript sampling parameters directly with the reference
polyline intersection diagnostic. The reproduction selected 24 samples in
the previous implementation and 25 in the reference implementation.
