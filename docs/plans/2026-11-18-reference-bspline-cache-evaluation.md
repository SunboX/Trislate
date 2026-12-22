# B-spline cache derivatives and knot lookup

## Repeated interval lookup

Both curve and cache lookups keep the previous integer span as a search hint. A new parameter must lie strictly between that index's current knots before the hint can be used. This also holds across different curves, in-place knot edits and nested evaluations. At a knot, direct curve evaluation selects the right-hand interval. The cache also checks for nearly coincident and repeated knots. Inside an interval, a gap exceeding `max(Number.MIN_VALUE, abs(originalParameter) * Number.EPSILON)` exceeds the reference spacing and the next knot cannot be selected.

In a private Chromium comparison of ordinary public imports, the median for the AP242 FTC10 sample fell from 1,216.3 to 1,168.5 ms. The related AP203 geometry sample fell from 518.8 to 500.7 ms and `jack_in_the_box.stp` from 3,482.2 to 3,392.3 ms. Each implementation ran in a separately warmed worker with six alternating measured pairs per model. Every complete ordered result matched the shipping WASM. A separate nine-round AP242 comparison measured 1,245.7 and 1,216.9 ms.

## Surface derivatives

The polynomial evaluator stores the higher-degree parameter on the outer axis. It passes that storage order to rational surface differentiation and maps the returned partials to U and V afterward. The previous JavaScript evaluator transposed the homogeneous rows into V-major order before conversion. For rational surfaces of higher U degree, two subtractions in the mixed derivative then ran in reverse order. Compiled second-order surface evaluation traces showed differences of up to a few units in the last place.

The evaluator now converts each independently allocated tuple in place, keeps its homogeneous weight available to later partials, and evaluates only the terms needed for the requested total derivative order. The recurrence for a partial of order `(i, j)` reads previously converted partials in the rectangle from `(0, 0)` through `(i, j)`. Every dependency of a returned first or second partial lies within that same total order. Detailed tracing retains the full homogeneous grid. The polynomial cache uses the actual width of the knot span. The compiled adaptor returned finite derivatives on synthetic spans as narrow as `1e-30` where the previous absolute width test discarded the cache.

The knot lookup bisects the integer distance between its bounds. Once the search reaches its final interval, knot span lookup clamps any further advance back to that interval. The JavaScript lookup returns it directly. Interior intervals retain the floating-point spacing test and skip coincident knots.

## Verification

- The live WASM tests compare every point, tangent and second partial for polynomial and rational surfaces with repeated knots, periodic knots, three degree orderings and independently varied parameter scales. A degree-one curve with a distinct slope on each interval exposes the selected reference span for 288 knot, neighboring and extrapolated parameters.
- Ten alternating pairs of warm, complete Node imports of `ph4m3-st.stp` measured a median reduction from 1,410 ms to 937 ms after the derivative change. Both outputs matched the complete reference result under signed-zero-sensitive deep comparison. The separate M8 import timings did not establish an end-to-end gain from the derivative change.
- A replay captured all 1,957,072 knot lookups during one M8 import. Every span index matched. Eight replays per timing sample took a median of 1,127.5 ms before the search change and 701.5 ms afterward across ten alternating pairs. Whole-import timings for the search change on rear and LQFP64 varied across runs. Both models' complete outputs matched WASM.

## Tensor sampling grids

B-spline surface grid evaluation owns a B-spline surface patch cache throughout its two-dimensional sample walk. Previously the JavaScript grid reused polynomial coefficients only when its caller had already established a surface evaluation context. Standalone grids, including those used for bounds, repeatedly rebuilt identical coefficient blocks. They now retain coefficients for the duration of the grid. A subsequent standalone call reads the current control net.

The reference implementation groups neighboring parameters using knot span lookup. Periodic inputs outside the principal interval pass through periodic parameter wrapping, and knot-coincidence spacing still uses the original parameter. Singleton groups supply their adjusted parameters and located spans directly to B-spline surface point evaluation. For larger groups, the coefficient cache locates its own adjusted parameter while local position evaluation receives coordinates from the grid's first lookup. Multi-period grids with nonuniform knots exposed differences between these two lookups. The JavaScript grid now follows both. Live WASM regressions cover either periodic axis, rational weights, singleton and cached groups, and samples one floating-point spacing from a knot.

During an import of `st203-bapl.stp`, 138 grids evaluated 190,224 points. Polynomial builds fell from 47,595 to 1,300. The 90 standalone grids contained 47,400 points and produced identical coordinates before and after the change. Replaying those grids in 12 alternating pairs reduced the median from 345.5 ms to 60.5 ms, with every pair faster. Across seven warm complete-import pairs the median changed from 6,384 ms to 6,139 ms. Five pairs improved, and both complete import outputs matched WASM.

## Meshing a registered control node

During Delaunay refinement, the mesher collects triangle centers and link midpoints during its deviation and minimum-size checks. It classifies these parameters, obtains a vertex ID for each interior point and submits the IDs to the triangulator as one batch. A failed insertion leaves its vertex allocated. A later insertion can reuse that ID after neighboring triangles change. Retries use the stored normalized coordinate, original evaluated point and current links. A generated batch with no interior points still runs the final constraint processing with an empty vector.

On the placed trim in the centimeter `rear.stp` import, the range walk registered a point whose first insertion failed the frontier test. The fifth control insertion selected the same point. Looking it up a second time by reconstructed coordinates allocated a new ID, which the replay rejected as a duplicate. Passing the existing face-wide vertex IDs straight to the triangulator restores the original vertex and its two incident triangles. Every one of the 1,982 control decisions across seven iterations then matched the reference UV and outcome. The complete 40-mesh public result matched WASM, including signed zeros, for absolute deflection 0.01 and angular deflection 0.25.

## Spherical owner pcurves and face deflection

Edge repair retains the previous projected endpoints while transferring a face wire. The reference same-parameter check evaluates the stored pcurve, which can be either a two-pole chord or a cubic on a circular edge. Reprojecting each circle independently in the JavaScript tolerance pass changed this choice in both directions. The resulting edge tolerances then changed the sphere range splitter's angular step and the meshing budget of an adjacent cylinder.

Bounds and owner tolerance measurement now read the same forward-wire pcurve construction, including its coefficient shifts and transferred working-unit curve domains. The regression compares the stored topological tolerances directly against the comparison build in both meters and feet. It also compares the complete public meshes with the canonical WASM importer.

The closed-spline spherical frontier passes its physical trim pieces through periodic wire shift correction before missing seam repair selects a cut. Joining the wire and recentering it can shift a coefficient twice. A translated and rotated trim exposed a one-ULP difference between the original interpolated pole and the healed pole used for seam selection. Replaying both translations preserves the reference meridian and the 3D points evaluated at the sphere range grid. Both closed trims, both placements and both output units are compared against the entire public WASM result.

## Linear extrusion control node registration

The natural extrusion mesher now keeps the same scaled mesh vertex index from physical pcurve registration through the range-splitter grid and each deflection-control batch. The surface adaptor resolves U tolerance from the basis curve and V tolerance from the face's working-space length tolerance. The oriented classifier tests all generated grid UVs before registration.

A generated rational quadratic with a repeated interior knot exposed two additional visits to retained node IDs in the ninth control pass. Each visit rebuilds adjacent elements and changes the order of floating-point normal accumulation. The reference and JavaScript traces match across all 2,063 insertions in that pass, including the selected circumcircles, deleted elements, recycled links and newly created triangle edges. The complete public results match for default and absolute deflections.
