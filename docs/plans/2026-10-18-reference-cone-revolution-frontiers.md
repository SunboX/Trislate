# Reference cone and line-revolution frontiers

The analytic cone descriptor can represent either a transferred `CONICAL_SURFACE` or recognized geometry from a `SURFACE_OF_REVOLUTION`. Reference meshing dispatch depends on the transferred surface type. The mesher uses conical range subdivision for the former and boundary parameter subdivision with deflection control for the latter. Geometry recognition must retain that provenance.

## Boundary contract

Base triangulation allocates nodes and links in curve-parameter order. Link insertion reverses the endpoints of a reversed edge, preserving the material-side direction without changing its allocation order. The classifier polygon is a separate, ordered wire traversal. Replacing stored link order with classifier order changes link identifiers, deleted-link reuse, and triangle emission even when the final graph remains equal.

Generated cone pcurves retain reference slant-distance V. Cone parameter recovery projects with 3D transformation multiply-then-translate arithmetic. Projected line construction checks the projected endpoint chord on its `23 + 22n` source-curve lattice before selecting a line or degree-one B-spline. Curved pcurves are interpolated in working UV units; converting their coefficients to document axial V before interpolation changes the result. Explicit working-UV provenance preserves those coefficients through the analytic wire replay.

The same stored-pcurve contract applies to ordinary circular and linear cone trims. Accepted analytic pcurves are evaluated at retained 3D polygon parameters, preserving a circle's constant stored V instead of independently projecting every 3D circle vertex. Direct cone wire dispatch uses reference conical range subdivision for both analytic and spline trims; it does not require a B-spline edge merely to select the reference algorithm.

Direct cone range splitting and predicate normalization operate in transferred working coordinates throughout. Stored slant V is read without a document-unit roundtrip; the support surface's origin and radius are transferred before surface parameter subdivision accumulates its twenty chord samples on three iso lines. Occurrence placement is applied after local point evaluation, with its working-unit translation. A public inch-source semicircular cone first diverged in these chord metrics: four reference metrics and all 76 normalized boundary UVs per face are now bit-exact. Public default/custom and foot-output checks retain positions, normals and oriented connectivity. Shared boundary polygons remain unchanged; newly evaluated interior nodes are converted back only for source output.

## Revolution contract

The original revolution evaluator uses rotation construction, including its translation arithmetic. Distance extrema on a surface of revolution projects the original point onto the meridian plane and computes line extrema; the opposite extremum rotates the already transformed point by pi. Cached endpoints subsequently use Newton surface projection.

Curve projection onto a surface retains only the preceding curve's two endpoints. Transfer consumes the wire composed with a forward face, so a reversed STEP face builds pcurves in reversed allocation order. Rebuilding them in raw STEP order loses the correct Newton seed. This changes V by a few ULPs and can flip a Delaunay diagonal at nondefault deflection.

Curve sampling divides the parameter interval by `N - 1` once, then evaluates `first + index * step`, with explicit original endpoints. Computing an index ratio first changes individual 3D samples and the interpolated pcurve knots. Reference transfer/Newton traces first diverged at the fifth sample of the 23-point lattice. After this correction, `bowyer_watson` also consumes raw UV directly through the reference range metric for every unit scale. A preliminary conversion through a second source metric adds rounding absent from parameter scaling; reference has no unit-equals-one exception.

Reconstructed revolution pcurves also require periodic wire shift correction before the mesh endpoint healer. A meridian projected at U=0 can join a circular rail ending at the equivalent U=2pi. Copying endpoints first folds that rail across the periodic seam. The helper composes edge order and direction with the forward face, translates whole pcurve coefficients, reevaluates retained polygon parameters, then restores the allocation direction before healing. Reference stored pcurves independently establish the shifted meridian branch. Two added synthetic semicircular cases vary taper, rail subdivision, rotation and scale, and compare default/custom positions, normals and oriented connectivity; disabling only period placement makes all four new checks fail.

Circular torus wires retain the same coefficient/parameter contract on both periodic coordinates. Swapping only evaluated U/V arrays or adding and removing a period on sampled points changes their low bits even when the final line origin is unchanged. Axis-aware coefficient translation preserves the original circle parameters through both period placements. On two public torus trims, independent reference original-pass output matches dist exactly; all 88 raw boundary UVs and 216 range-splitter candidates per face then match bit-for-bit. Reference curve-order node allocation and material-oriented links must also survive separately from the cyclic classifier walk, because triangle emission order affects float normal accumulation even after connectivity agrees.

## Singular predecessor topology

Owner sampling inputs preserve `VERTEX_LOOP` coordinates as well as edge loops. At a cone apex, surface singularity detection supplies the natural U interval `[0, 2pi]` at `V=-R/sin(angle)`, and degenerate edge repair installs that complete pcurve. The geometric apex must match the retained vertex within reference transfer precision; an arbitrary empty bound cannot donate a seam. An earlier conical owner can therefore split its shared circle at the natural seam before an adjacent cylinder chooses its own seam. Dropping the vertex loop previously lost that replacement and changed subsequent tangential parameter accumulation.

The same vertex-loop support participates in the shape box even though it has no 3D edge. A synthetic predecessor first diverged in its bounding box before sampling: omitting its apex reduced the reference average size from `6.073333533333333` to `5.366666866666667`. Retaining the point restores the reference relative deflection. Joint position/normal bijection is required for these regressions because the two sides of a periodic seam have coincident XYZ and distinct incident normals; nearest-XYZ tie breaking can report a false normal discrepancy. Regression guards retain the strict `1e-7` normal bound and complete oriented connectivity.

The cone's axial frame and its original revolution frame can differ by pi/2. The parameter regression derives expected cone UVs from independently checked reference XYZ, rather than comparing angles from distinct frames.

## Original-pass diagnostics

`tools/inspect-reference-step-trace.mjs --original-meshing-pass` activates the reference collector around ordinary assembly serialization. It skips the preliminary selected-face triangulation and the subsequent selected-face or owner remeshing. These extra passes can change retained pcurves or the final Delaunay graph even when their positions agree. This mode does not replace an empty trace with another transfer/meshing pass, so a missing selection remains visible. Use `--faces` for serialized face IDs and `--step-faces` for the corresponding STEP identities; compare the captured output mesh to checked-in dist before using its UV or replay records as an oracle.

The collector caches source identities and failed lookups using exact shape equality, including orientation and placement. Requested-face shape identity test selection remains unchanged. The original-pass regression checks four public revolution faces against dist using unrounded trace XYZ, retained UV and full oriented connectivity. The diagnostic public mesh writer exports Float32 arrays, so its separate public-output check explicitly packs reference coordinates/normals to Float32 rather than increasing geometric tolerances.

## Normal accumulation units

Face serializer calls vertex normal calculation before applying an occurrence placement. Reference triangle area vectors are accumulated in float storage after STEP has transferred node coordinates into the requested assembly document unit. Even uniform coordinate scaling changes this float accumulation. The serializer therefore converts its face-local source coordinates with `positionScale` before computing normals, then applies the occurrence's normal transform separately. Mixed circular/rational cone regressions check default and custom deflection plus centimeter, inch and foot output against dist with the unchanged strict normal tolerance.

## Evidence and acceptance

- Public revolution trims are compared through the public importer against checked-in dist for default and nondefault parameters, including referenced positions, normals and the complete oriented graph.
- Synthetic revolution trims vary rail subdivision, angular span, taper, proper axis rotation and scale. Reference diagnostic geometry and connectivity were independently checked against dist before using the diagnostic UVs.
- Two public spline-bounded cone faces have 42 boundary nodes and 14 reference cone splitter nodes. Both default and custom public-import comparisons pass positions, normals and oriented connectivity.
- Rational spline cone tests retain six structural scenarios. The initial default-setting discrepancies first diverged in shape bounds and therefore relative deflection: one split-rail case had reference average bound size `4.013818246910805`, while source deflection corresponded to `4.0666560030516415`. Reference nonplanar surface bounds exclude the separately conservative edge boxes. With that bounds correction and working-UV preservation through B-spline sample deduplication, all six default/custom scenarios pass positions, normals and full oriented connectivity. No count quota or fixture-specific production rule compensates for the gap.
- Circular cone tests retain six additional default/custom scenarios with split rails, changed span, taper, rotation and scale. All pass strict positions, normals and full oriented connectivity. The public PCB cone passes default/custom settings, and the complete component passes the default strict audit. The expanded custom whole-model regression keeps unrelated cylinder and torus discrepancies visible.

Relevant reference sources are meshing algorithm selection, base triangulation, cone parameter subdivision, boundary parameter subdivision, surface of revolution evaluation, distance extrema on a surface of revolution, surface analysis and curve projection onto a surface.

## Translated composite cone boundaries

Translated `CURVE_BOUNDED_SURFACE` lines preserve the numeric interval of their supporting
trimmed curve. Projecting their endpoint XYZ again can change that interval by an ULP,
which changes the tiny transverse slope of the generated 2D line. The analytic cone
sampler now consumes the retained interval and evaluates the stored working-unit pcurve
before converting its slant V into document axial V. Its exact working UV survives allocation
through the shared provenance helper.

Wire point collection feeds oriented pcurve samples, excluding
each traversal-terminal sample, into the range splitter before shared vertex allocation.
The cone frontier therefore measures its range from that classifier sequence rather than
its merged frontier nodes. Those two sets may differ at a shared endpoint by an ULP.

For a translated single outer cone wire, wire orientation correction runs before the
mesh model healer joins endpoint arrays. The curve-bounded route now repairs negative
unwrapped UV winding before replaying the cone frontier, as the translated cylinder route
already does. Reversing only the final triangles kept the wrong projected endpoint owner,
range V minimum, and predicate scale. Existing B-Rep face routes keep their transferred
orientation. Generic synthetic cone tests cover both boundary orientations at default,
changed angular deflection, and inch output; circular and line projection unit tests cover
missing interval handling, retained trim parameters, and working UV provenance.

## Composite translation vertex lifecycle

Composite curve transfer independently constructs each trimmed edge, runs
wire reordering in 3D, then calls wire connectivity repair before face pcurve meshing.
The topology cache now retains that lifecycle for translated curve-bounded wires. Curve
evaluation uses working coordinates and retained numeric trim intervals; the
original source intervals remain unchanged. Edge construction shares a closed curve's
natural first vertex before applying segment reversal. The reorder walk uses XYZ distances,
including Z, while the existing pcurve walk retains its 2D behavior.

Wire connectivity repair visits adjacent joints in descending order. Its replacements preserve vertex
identity and follow vertex merging: containing tolerance balls retain
their center, otherwise the enclosing ball uses the reference weighted center and `1.0001`
tolerance multiplier. A discontinuous final segment leaves the wire open. This stage runs
before shape bounds, owner tolerances, and surface sampling, so all incident surfaces receive
the same healed endpoint without changing their curve parameter range. Unit tests exercise
working units, reversed occurrences, closed curves, distant gaps, and idempotence; public
comparisons retain complete hierarchy, vertex slots, and oriented connectivity.

## Restricted cone support bounds

A B-spline edge may cover an interior interval of its supporting 3D curve. Reference
STEP edge transfer first projects the vertices and retains that interval;
curve projection onto a surface fits the restricted curve adaptor. Two code-owned
rational latitude trims, including rotation and scaling, reproduced every reference projected
pole exactly only after using that retained interval. The cone wire bounds helper now
recovers missing transferred ranges with the existing reference STEP endpoint projector and
fits the corresponding restricted domain.

After continuous-wire period placement, UV bounding box expansion passes each retained edge
range to planar B-spline bounds calculation. That function segments the pcurve before
bounding its control hull. The cone helper uses the existing reference B-spline hull bounds
implementation with zero enlargement over the actual range, rather than unioning every
pole of a potentially broader pcurve.

Cone bounds calculation compares each latitude radius with linear tolerance in reference
working lengths. The support helper now receives the explicit transfer scale for that
comparison. Its returned box stays in document coordinates. A new opt-in cone branch of
`TraceAnalyticSurfaceParameters` accepts `bounds: [uMin, uMax, vMin, vMax]` in reference slant
coordinates and exposes the actual analytical cone bounds result. The immutable diagnostic
snapshot is `/tmp/comparison-reference-oracle-cone-bounds-20261019-063735`; JavaScript and WASM hashes
were checked before and after copying. Low-level unit tests cover radii above, below, and
adjacent to the working-unit coincidence tolerance without STEP shape healing obscuring the
support algorithm. Complete original-pass trace positions and triangles are independently
checked against dist before using pcurves or bounds in the varied STEP regressions.
