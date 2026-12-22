# Reference polygon interference

Planar wire healing depends on curve intersections, including ranges where two approximating
polygons lie within their combined deflection. A plain segment-crossing test loses those ranges
and cannot reproduce the later reference edge cutting and wire splitting.

`src/brep/topology/faces/polygon-interference.mjs` ports polygon interference test, its section-point
occurrences, and the relevant tangency region operations. It preserves reference segment scan
order, endpoint incidence, crossing arithmetic, deflection-based tangent intervals, nearby-point
suppression, tangent-zone insertion/merging, and final section-point cleanup. Reference quirks that
affect those outputs remain documented at the corresponding operations.

The input polygon uses adjacent point pairs, deflection, closure and optional raw bounds/gap.
Output occurrences retain reference one-based segment or vertex indexes and local fractions;
conversion to curve parameters belongs to the recursive curve-intersection caller. Dimension
values match intersection location type: external 0, edge 2, vertex 3.

Four synthetic tests cover transverse crossing, collinear overlap, self interference and empty
interference. A separate live reference regression captures all recursive polygon-pair inputs and
outputs while healing an isolated curved plane from the public AP203 fixture. All 209 captured
pairs match exactly, including complete tangent-zone point order and floating-point values.
These results validate the polygon stage; the recursive curve solver and application of its
intersections to topological edges are separate integration work.
