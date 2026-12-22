# Cylindrical wire projection and period placement

The importer preserves the rounding history of each stored pcurve through projection, wire repair and boundary tessellation. Translating a line by an angular period and translating it back can change its binary64 origin and the Delaunay diagonal on a cylinder.

## Wire placement during topology repair

When aligning a wire across periodic boundaries, the repair pass adds the previous edge's endpoint to its first bounding box before joining the next pcurve. An intermediate gap between 0.2 and 0.8 of a period extends the walk back to that junction. If no translation was required and the box center lies strictly inside the surface's natural range, the method returns immediately. Only the remaining wires require a second box over each stored curve's first and midpoint parameters. On a torus the decision uses both axes together.

The compiled reference projector and SRC produced the same four input lines on the cylindrical faces examined in AP203 FTC07. The additional midpoint pass formerly translated them all by one period. The resulting positions agreed while the rounding of a single cocircular diagonal changed the connectivity and normals.

## Endpoint cache for projected curves

To fit a line in parameter space, the projector reads the preceding curve's ordered pair of spatial points and their UV coordinates. It processes the first endpoint, last endpoint, second sample, and penultimate sample in that order. Each projection can increase the squared matching tolerance by its squared gap. The last matching cache entry supplies the periodic repair anchor.

The reference logs for AP242 FTC07 showed a near-end interior probe matching the previous curve within transfer precision. The earlier JavaScript path retained the endpoint hit. Both chose geometrically equivalent periods, but the subsequent topology repair translations rounded several line origins differently. The revised path retained the working classifier coordinates on all 30 nodes on each checked face.

The owned pcurve cache includes the complete ordered pairs of spatial and UV coordinates and the range of tolerances that preserve every observed strict comparison. An alternate precision can reuse a chord or interpolation when those comparisons and the reference normal-line check agree.

After rejecting a chord, the interpolator retains the repaired first probe when line fitting found its starting point in the cache. When periodic repair requests recomputation, the interpolator searches the original spatial point cache again at the unmodified projection precision and keeps the matching predecessor's UV. Its interpolation runs in the transferred units. Synthetic rational arcs on a cylinder reproduce both branches, including a seam crossing whose saved first U changes the entire interpolation by one turn. The tests compare the working poles fitted from the reference projection samples and the complete public mesh in millimeters and centimeters.

## Verification

The published WASM and the source importer produced exactly equal public results for the AP203 geometry-only and AP242 edition 2 FTC07 models at all 20 tested combinations of units, deflection type and angular deflection. The direct compiled diagnostic uses a synthetic oppositely parameterized circle and cylinder at two radii with varying precision to check reference pcurve values across an interior-probe cache hit. The wire tests also exercise a smooth spline that extends beyond the endpoint box on a cylinder and a two-axis torus.
