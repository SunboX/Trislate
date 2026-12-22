# Reference frontier regression scope

The periodic B-spline frontier regression compared the entire reference boundary and triangle
graph at one explicit public meshing parameter set. Its earlier setup combined face deflection
`0.023037910395998694` with an occurrence edge deflection `0.004950832296761918`, then compared
four recorded seam diagonals without retaining the reference's complete input scope.
It also discarded the boundary data's separate constraint links, even though the returned
vertex pool follows reference allocation order rather than classifier wire order.

The full-shape reference trace at absolute deflection `0.023037910395998694` and angular
deflection `0.5` retained 78 boundary nodes and 76 frontier triangles for source face 1956 of
the archived AP203 periodic assembly (`79b3499ecd01:test/testfiles/steptools-ap203/jack_in_the_box.stp`). With the same budget supplied to JavaScript
face and edge sampling, and the returned constraint links supplied to replay, every reference
frontier UV coordinate and triangle connection matched. No production meshing change was
needed for this regression.

The archived frontier regression (`79b3499ecd01:test/src/mesh/structured-bspline-replay.test.mjs#L547`) stored two
SHA-256 digests from the original full-shape capture at revision `109c1a3b68`. One covers the
ordered UV vertices. The second covers the sorted list of triangle keys, including duplicate
triangles. Each key uses UV coordinates rounded to nine decimal places. This preserves the
original comparison tolerance and ignores triangle allocation order. The original capture
remains in Git at commit `4230a415`.

The diagnostic comparison recorded the frontier stage with control and insertion histories
disabled. The absolute deflection fixed the edge discretization independently of the shape
bounds. The [current generated tests](../performance-tooling.md#independent-feature-tests)
use their own inputs and expected results.
