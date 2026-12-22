# Closed extrusion and planar cap meshing

Closed extrusion shells now use their reference edge parameters, stored pcurves, missing seam topology, extrusion range splitter, and shared constrained Delaunay/control replay. The former row-index tables, fixed UV grids, pole-signature quotas, coordinate-dependent removal buckets, and triangle fan templates were deleted. The adjacent planar closed-rail sampler no longer limits classifiers to 32/33 points or applies a fitted deflection multiplier.

The reference implementation establishes each required behavior:

- STEP B-spline curve construction calls periodic conversion for a declared closed curve of degree greater than one when its endpoints meet B-spline closure test. Periodic parameter evaluation is retained independently of the equivalent clamped pole storage. The original periodic domain remains unchanged when a curve adaptor is trimmed.
- Periodic curve parameter wrapping leaves exact domain endpoints intact and wraps parameters outside the domain before evaluating the polynomial span. This matters when range splitting reaches `last + epsilon` through incremental stepping.
- Projected line construction projects the first, second, penultimate, and last source points and adjusts periodic coordinates before checking the UV chord. A full closed rail therefore becomes the reference 2D line when its parameterization supports that representation.
- Face repair translates stored pcurves to their common periodic interval. Translating already sampled UV points loses precision through an unnecessary add/subtract round trip. The rewrite translates the line origin or spline poles, then evaluates them.
- Meshing registers each rail in its natural parameter order, inserts missing seam links, and preserves distinct UV nodes that share an XYZ seam position. Its coupled extrusion interval filters generate candidate surface nodes; the live triangulator decides node acceptance and connectivity.
- Reference plane faces use the same constrained Delaunay boundary replay. The independent planar entry-point cleanup enables this for closed spline classifiers after their reference edge parameters are retained.

The archived extrusion test (`79b3499ecd01:test/src/compat/closed-extrusion-reference-replay-parity.test.mjs`) compared six closed extrusion shells and six planar caps against live public `dist` WASM, at default settings and at an absolute deflection of 0.001 with angular deflection 0.35. All 24 comparisons cover vertex and triangle counts, positions, normals, and the complete oriented geometric triangle graph. Periodic seam duplicates remain distinct in vertex counts. `closed-bspline-parameter-periodicity.test.mjs` adds synthetic declared/undeclared and trimmed-domain parameter tests.

The AP203 mixed analytic/B-spline closed extrusion also matches all 1814 vertices and 3465 triangles, with maximum coordinate distance 3.21e-14 and identical geometric triangle connectivity after canonicalizing duplicated seam coordinates. Its live oracle regression includes normals. This validates the removal of the old filtered replay and bounded control/grid fallbacks without implying gallery-wide parity.
