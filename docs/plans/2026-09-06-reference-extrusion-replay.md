# Reference extrusion replay and stored line representation

The dense extrusion path selected triangulation algorithms by B-spline pole count,
forced rising diagonals, removed two lower-row nodes to insert a terminal node,
and inserted a selected high-curvature node after replay. These rules are absent
from the reference implementation and were removed. The path now accepts a B-spline
extrusion with two straight connectors and B-spline rails independently of degree,
pole count, and neighboring surface classes. It reuses the reference range splitter,
constrained Watson insertion, and deflection control without a requested node count.

The original regression was isolated with an ESM-loader A/B that disabled only the
new shared polygon cleanup call. That restored the two public face summaries, but
reintroducing the omitted reference cleanup would have retained an incorrect meshing
sequence. Replaying the true public occurrence settings instead proved that the
shared implementation already reproduced the reference 50/62 and 76/110 node/triangle
meshes exactly. The old extrusion corrections caused the missing triangles.

Reference polygon cleanup also retains its polygon links for the
subsequent polygon triangulation. A separate failing-first synthetic regression now
checks that free polygon-boundary links retain their original identities. The
focused shared polygon suite passes all 16 tests after that correction.

The wider eleven-face oracle found a further distinction in
projected line construction: after validating a projected
chord, reference constructs 2D line when its UV length agrees with the source
parameter interval within parameter tolerance. Otherwise it creates a
straight degree-one B-spline. JS previously always selected the latter. The new
straight-pcurve helper follows the reference representation decision, normalization,
line origin, parameter evaluation, and reference UV units. The closing edge also
updates the shared wire node's UV before its duplicate endpoint is discarded.

Verification uses checked-in `dist`, full public occurrence transforms and meshing
budgets, and full-shape reference traces. The public regression covers eleven dense
extrusion faces at default and finer absolute settings. It checks a bijective
position map and the complete oriented triangle multiset, rather than accepting
counts alone. All twenty-two default/finer graph comparisons now pass. The last
finer-setting difference was a missing projection from the previous UV endpoint-cache continuation:
the cache must participate before line fitting constructs its origin and direction,
not as an endpoint correction after meshing. With that correction the entire
54-node reference classifier wire agrees bit for bit. The obsolete post-meshing
endpoint reprojection was removed.

The same replay also replaces the old complex-extrusion fallback's fixed
16-boundary/26-interior quotas, forced rising diagonals, special one-node repair,
and fallback searches for a requested triangle count. No gallery-wide parity is
claimed by these focused extrusion checks. The former complex-strip reference trace
regressions also pass after the budget removal (accepted seeds and complete UV
triangle geometry).

Diagnostic artifacts for this investigation are under `/tmp/comparison-smd-*` and
`/tmp/comparison-dense-*`. They are diagnostic output only and are never read by production
code. No sampled coordinates, graph templates, or fixture identifiers are added to
production source.
