# Placed cylindrical support bounds

The first divergence on three small cylindrical faces in the public assembly fixture
was the free shape's relative deflection. The retained boundary UVs and V-axis metric
already agreed with the original meshing pass. The source angular step was
`0.30354027575730247`; reference retained `0.30354027575730397`.

The opt-in `ReadStepFileWithTrace` face diagnostics now expose the cylinder range
splitter's effective linear deflection, angular deflection, minimum size, radius and
computed angular step. These values come directly from cylindrical range initialization
and are recorded only for selected faces. Ordinary import behavior is unchanged.

The bounding box for a nonplanar face uses the surface restricted to the face domain.
For a cylinder, transform the analytic support before constructing
the two latitude circles. Evaluating local surface extrema and transforming their
points afterward changes the bounds' floating-point residues. The placed path now
retains the original stored pcurve domain, transforms the support with unit direction arithmetic,
and bounds the constant-V circles in the same way as for the local support.
Vertices that already belong to the face do not contribute
independently to the finished surface support box.

The calculation depends on the following steps.

- Accumulate the bounds of each shape.
- Extract the cylinder from the trimmed face.
- Bound the cylinder over the retained parameter range.
- Transform the cylinder into its placed coordinates.
- Apply the placement to the coordinate frame.
- Initialize the cylindrical intervals and compute their scale.

The new public-face regression checks every retained position, normal and oriented
triangle on three affected faces, preserving their complete original shape's meshing
and owner context. It fails against the preceding frozen source and passes with the
placed support calculation. The diagnostic build's selected raw output faces were
independently checked against the checked-in WASM positions and oriented connectivity.

The fourth investigated cylinder diverged earlier, during ellipse endpoint transfer.
The trigonometric equation solver uses simplified analytic branches with
its absolute `1.5e-12` coefficient threshold before the quartic/Newton path. The source
now preserves those reference cardinal roots in working units when deriving ellipse
edge intervals. Five varied code-owned tilted ellipses compare their endpoint root
representatives directly with the original transfer trace.

The generated ellipse pcurve retains the endpoint cache of its owner.
The projection pass retains the four line fitting endpoint probes when periodic repair does
not request recomputation. This includes a cached value exactly at the upper periodic
seam. The subsequent walk uses periodic range normalization, preserving both valid
endpoints of the interval, and interpolates the resulting sample array. Its endpoint
cache belongs to the projection pass before later wire coefficient translations.
Lazy predecessor preparation follows the same rule for ellipses and straight curves.

An uncached first endpoint is normalized into the surface interval before that
continuity walk, even when line fitting placed it in an adjacent interval. Deferring
this normalization until the complete array or fitted poles are shifted changes
interpolation rounding. Retained ellipse samples now keep their supporting pcurve
and parameters, so later periodic shifts act on the stored coefficients.
These operation-order corrections also make the complete default public result of
the multi-edge ellipse gallery model pass the strict reference comparison.

All four selected public face graphs pass. The neighboring connector test exposed
the upper-seam endpoint rule and passes with it; the focused ellipse integration run
passes 57 tests. The shared-cap and placed-support changes do not establish complete
gallery parity.

The complete multi-edge ellipse result also passes the inch-unit and tighter
absolute-deflection comparisons. Their first divergences were in seam selection
and composition, before triangulation:

- Missing seam repair reads generated ellipse pcurves in working units. Ellipse
  frontier preparation now resolves and registers the same owner endpoint cache
  as other generated curves, and shared spline owners retain their unit settings.
- Wire validation and missing seam repair retain evaluated pcurve endpoints. Subtracting
  and adding an unchanged span can round a symmetric candidate differently and
  select the opposite seam. Unwrapping now preserves an unchanged endpoint.
- Missing seam repair constructs a trimmed surface over
  `[seam,seam+period]`. Shell assembly setup obtains its period by
  subtracting those grid joints. Wire splitting along a line translates the stored pcurve into
  that interval before analytic 2D intersection solves its line intersection.
  The shared-circle sampler follows this coefficient history before copying the
  replacement edge ranges; translating an already solved parameter loses bits.

Opt-in reference healing diagnostics now report every requested composition's line
coefficients and seam-candidate line coefficients. A former hard-coded diagnostic
parameter filter was removed. The selected original-pass diagnostic faces agree
with checked-in WASM positions and oriented connectivity. The new whole-result
regression compares retained nodes, positions, normals, metadata and triangles
at all three parameter settings.

The old multi-hole fallback that prescribed a cardinal split from a two-ellipse
edge pattern was deleted. Periodic shared-circle replacements are obtained from
the general missing-seam composer rather than that topology fingerprint.


Shared ellipses now follow topology replacement's face traversal order. A later periodic owner
sees the physical pieces donated by its predecessors when choosing a common
seam endpoint. It interpolates a separate projected pcurve over each piece's
retained parameter range. Original-edge tolerance validation retains its earlier
projection context; post-topology replacement composition requests the physical piece context.
Owner contexts cache both that projection and the seam decision to avoid
repeating the predecessor graph for each shared edge.

The original reference trace showed a donated ellipse interval beginning at
`5.819537698178739`, with a later seam value `6.299999998147701` in its V component.
Projecting the complete ellipse first instead produced `6.3`. Retaining the
physical projection makes all five investigated cylinder faces agree with reference
positions, normals and oriented connectivity at default, inch and tighter
absolute-deflection settings.

The artificial seam's two pcurves share one physical edge. Mesh generation allocates
both representations together at the first occurrence. Shell assembly also runs
periodic wire shift correction on the composed wire before wire assignment to surface patches translates its coefficients
back into the composite patch. Both operation-order contracts are now retained.
A topology-pattern gate no longer prevents the reference conical frontier from
handling two separate closed circular rails. Final shared circle polygons include
cuts donated by later owners as well as those present during initial healing.


The retained-ellipse sampler now shares the actual periodic owner intersection
parameters with planar consumers. This replaces the old zero-seam search and the
open/closed ellipse owner-pattern heuristics. About five hundred lines of those
rules were removed from loop-and-edge-sampling. Physical polygons retain their
source parameters and copied intervals, allowing the planar multiwire reference
triangulator to consume the same edge pieces. The investigated planar face now
matches the complete reference graph; its former cut point differed by about
2.5e-7 in document coordinates.

A broader gallery audit exposed an axial-line regression in the new line cutter.
Analytic 2D intersection's normalized determinant test uses machine epsilon for parallel lines. A
nonzero U residue below that reference threshold must not create an interior split.
The default full socket result passes after restoring that exact reference test;
a tighter custom-parameter comparison remains under investigation.


The remaining default conical differences were traced to two additional reference
contracts. Missing seam repair reads the generated cone pcurve, rather than a fresh
inverse projection of the document-space circle. Surface parameter subdivision caps the
sampled U span against the repaired periodic surface before measuring its metric.
At a closed-wire junction on the cutting line, line intersection parameters averages the two
endpoint projections; edge range copy then evaluates the copied seam
range even for alpha=0,beta=1. The separate averaging and range-copy operations
produce the reference endpoints and the later mesh repair/Delaunay graph.

The tighter cone comparison located the next divergence in
seam edge refinement: it measures every pcurve endpoint
before range adjustment and inserts seam parameters with `first + index * step`.
The face mesher subsequently measures oriented polygons with final endpoints
omitted, adjusts the periodic range, and generates the conical range subdivision lattice.
The periodic cone composer now follows those separate stages and uses the reference
polygon containment classifier tolerances before constrained surface-node insertion. This
replaces the fallback for cones requiring interior nodes without prescribing
counts or connectivity.

The complete default, inch, and tighter absolute-deflection public results of
mohne now pass the strict reference comparison, including retained slots, metadata,
hierarchy, normals and oriented triangles. Full-gallery acceptance remains
incomplete.

The tighter socket trace subsequently identified coefficient placement before
shell wire collection as its first remaining divergence. Shell assembly joins physical
segments while their pcurves retain their original periodic branches. Its later
periodic wire shift correction pass applies the period translations and centering separately. The
composer now collects unbranched manifold cycles in that order and retains the
unplaced coefficients until periodic wire shift correction. Reference snapshots confirm the endpoint
ownership sequence; socket passes the complete strict comparison for default,
inch and tighter absolute-deflection parameters.

Independent cone fixtures exposed another first divergence in missing-seam
selection: an earlier owner has already replaced a shared circle before the next
owner generates its pcurve. The old selector interpolated endpoints of the
unsplit pcurve. It now projects each physical replacement interval independently.
The rotated/scaled closed-cone fixtures and six varied code-owned cone-lattice
cases pass without changing their graph assertions.

The frozen 18:51 full-gallery audit passes all 34 PCB models and 49 of 54 AP203
models. The complete AP203 browser gallery reaches 108/108 ready cards. Remaining
default failures are jack_in_the_box, moon_buggy_asm, rear, st203-bapl, and
weldment_asm_solid; the later coefficient and donated-circle fixes still require
a fresh complete gallery audit. Acceptance is not complete.

The remaining spline-trimmed cone investigation found an inconsistent projection
factory: the shared-owner context fell through to a degree-five approximation,
while the reference cone uses the existing cubic interpolation path. Connecting that
path and replaying earlier physical B-spline replacements produces independent
projection bases for subsequent owners. Same-owner shell assembly cuts retain their
complete basis. The vertical-line intersector now translates working pcurve
coefficients before solving, following wire splitting along a line's actual period interval.

The periodic frontier also retains the shared closed-circle polygon after reference
midpoint refinement by a B-spline co-owner; reconstructing only its initial
circular curve sampling walk discarded those insertions. Both investigated conical trims
now match complete reference face position/normal/connectivity checks for default,
inch, and tighter absolute-deflection parameters. The focused combined run passes
13/13 tests. Other jack_in_the_box faces and the five-model gallery failures remain
under investigation.

The singular spline cone now uses the same retained-pcurve composer. Its collapsed
U edge comes from degenerate edge repair's natural cone singularity, and its two distinct
apex UV slots survive reference registration. The old cap reconstruction and its
unused seam-triangle restoration code were removed. The singular/apex regression
batch passes 195 tests without changing its expected results.

A later spherical owner also splits one shared B-spline. Missing seam repair's reference
single-open-wire branch creates a pole edge over [0,2*pi], whose zero endpoint
selects the seam. That owner's physical cut is now retained by its cone neighbor.
Reference projection-input logging then located the remaining range divergence:
The projection pass recenters the uncached spherical sample array before cubic
interpolation, rather than translating its poles afterward. Replaying that stage
matches the reference cone range metric. All three investigated spline/ellipse cone
faces pass strict position, accumulated-normal and oriented-connectivity checks
for default, inch, and tighter absolute-deflection parameters (4/4 targeted tests).

The two remaining planar ellipse trims now retain their physical replacement
parameters from periodic extrusion owners. Reference tracing proved that these
extrusions store straight pcurves; line fitting's geometric chord check now precedes
interpolation for analytic source curves too. Their seam cuts use the reference
pcurve intersector. The former natural-2pi split shortcut, including its topology
pattern gate and parameter-free polygon output, was removed. The planar tests
pass default, inch, and changed-deflection comparisons (17/17). This exposed and
fixed an existing projection scaling crash on analytic extrusion bases.

Full spheres now follow natural boundary insertion / face construction's exact
circular meridian, degenerate pole edges, reference range metric, and sorted Delaunay
insertion. The explicit pole-cell triangle rewrite was deleted. Code-owned
spheres at three sizes, placements, orientations, units, and deflections pass,
as do both complete spherical output faces previously failing in the assembly.
The reversed single-circle sphere cap composes the source edge with the forward
face visited by shape traversal before allocating seam pcurves. Its
complete output graph and attributes pass all three parameter sets (17/17 tests).

For the remaining periodic B-spline band, reference traces located an isocurve
arithmetic divergence immediately beyond the basis period. True periodic curves
now apply periodic curve parameter wrapping, retaining their basis
period independently of adaptor trims. The healed rectangular support continues
its knot intervals across the periodic cut. The band's bespoke periodic-row
retention was replaced by the common NURBS analytical filter. Periodic wire shift correction's separate
join and centering coefficient translations are retained on both circular rails;
combining those shifts loses the reference range endpoint and changes two Delaunay
diagonals. The investigated B-spline band and its dependent cones now pass strict
positions, accumulated normals, and oriented connectivity for default, inch, and
changed-deflection settings (4/4 tests).

Verification restarted against an immutable source snapshot at 19:45:19 after
these changes. The older 19:03 and 19:14 full test runs were stopped as superseded;
their partial logs are not final validation. Both repo-owned full test commands,
the complete strict gallery audit, and refreshed browser galleries are in
progress. Overall acceptance remains incomplete until those checks and the
remaining model mismatches are resolved.

The 20:13:46 immutable default-gallery audit passes 85/88 complete models:
34/34 PCB models and 51/54 AP203 models. Remaining default failures are `rear`,
`st203-bapl`, and `weldment_asm_solid`. Default `moon_buggy_asm` now passes the
complete strict result comparison. Its non-default parameter checks still expose
other planar/frontier connectivity differences; default acceptance does not imply
acceptance across units or deflections.

Full tori now retain the two physical natural seam circles and use the reference
Delaunay insertion pipeline, replacing prescribed rectangular-cell diagonals.
Three code-owned variants and the four repeated assembly occurrences pass all
three tested parameter sets (4/4 tests). Shared circle owners now preserve singular
VERTEX_LOOP bounds: natural boundary insertion creates the degenerate companion before
missing seam repair evaluates the new vertex on the conical support. Three synthetic
cone/cap variants across three unit settings pass, alongside the existing conical
tests (21/21 combined).

Line-revolution replay now uses transferred line intervals, raw projection-cache
endpoints, and the reference increasing-parameter healer input. Caching evaluated
2D line endpoints instead of line fitting's raw projections was the first divergence
in the rotated/scaled inch fixture. Restricted line-revolution bounds follow
the 33-by-33 parameter grid. The combined revolution/cone
regressions pass 38/38 tests.

Working-unit checks exposed an extra area-based segment test before reference cavity
triangle construction. The reference reader's normalized distance tests already handle these
links; the extra test removed valid small-metric triangles. Removing it restores
0603 meter/foot parity. Spherical insertion now retains the surface parameter subdivision
tolerance after normalization. The ratio-deflection fallback tests linear tolerance in
the transferred unit, and pcurve midpoint refinement applies curve tessellation's
working-unit minimum precise deflection. Nine varied synthetic small-sphere cases
pass across meter, foot, and default units. The combined working-unit/replay
regression run passes 67/67 tests.

The independently parameterized cylindrical interval regression was traced to its
first difference in the reference support box, before angular range splitting.
Working cylinder support bounds retain reference pcurve coordinates and evaluate
the transferred circle frames directly. Its full comparison now passes all
17 tests across units and orientations.

The 19:45 frozen full suites remain a historical checkpoint while later changes
are verified separately. They expose additional existing compatibility and
file-size failures. Six production modules still exceed the repository's
1000-line guard. Complete latest-source suites, final browser refreshes, the
remaining gallery failures, and non-default parameter parity are outstanding.

The corrected elementary frontier polygon investigation located a separate reference
allocation difference. Triangle insertion calls triangle insertion, binds its
circumcircle using the explicitly supplied node triplet, and calls triangle removal
when binding fails. JS now removes that element while retaining its allocated ID,
links, and nodes. The original BAPL face replay matches every boundary insertion
and its final 36 retained nodes (16 unused), 17 oriented triangles, and reference
normals. Synthetic collinear, coincident-node, discontinuous-link and narrow-circle
lifecycle tests pass. A complete retained-face importer regression passes against
original-pass reference diagnostics and the public dist result. The extended reference
frontier diagnostics passed the original-meshing-pass preservation gate.

The five remaining default weldment face failures were cylinders whose inner
wires never entered JS's frontier. Reference shape traversal selects the repaired
outer wire with outer wire selection; mesh initialization
allocates all wires using one registry and reverses each stored link according
to its pcurve orientation. The replacement replays that lifecycle, including
stored-pcurve relative classification and reference signed wire area outer selection.
All five original face graphs match reference; the complete weldment passes default
and inch output. Twelve varied public-face subset comparisons pass across two
hole structures, rigid placements, and three parameter sets. The custom absolute
0.035/angular 0.41 whole assembly still differs in mesh 0 connectivity and remains
an outstanding failure.

The obsolete 1172-line closed B-spline/circle cylinder rail implementation was
removed. Single closed edges now enter the common analytic wire builder, while
noncontractible rails use the existing reference missing-seam composition path.
Focused reference tests and a complete gallery audit are checking that removal.
Five other production files still exceed the line-count guard.

The frozen 19:45 consolidated suite completed: 2398 tests, 2343 pass, 46 fail,
with skips/todos reported separately. That predates the later precision, circle
binding and multiwire changes. A new consolidated suite and full gallery audit
are running against the immutable 20:46:24 source checkpoint. Browser checks
reached PCB 68/68 and AP203 108/108 ready; loading completion is not parity proof.
Latest full-source acceptance, remaining BAPL/Rear faces, and non-default settings
are still outstanding.

The next original BAPL divergence was in pcurve interpolation, before mesh
insertion. Its open STEP surface flags conceal geometric U closure at the reference
projection precision. Reference pcurve approximation
checks for U closure at the projection tolerance; JS incorrectly gated the stored
walk correction on the descriptive periodic flag alone. The replacement uses the
existing reference geometric closure measurement, reference period arithmetic, cached
endpoint handling, and `resolveSeamJump` midpoint validation.
A requested-point reference trace captured 67 raw and corrected interpolation samples;
the JS raw walk and its repaired walk both match every reference scalar exactly.
The affected original face now retains all 53 reference positions exactly and the
reference one-triangle graph. Its two default rigid-placement subset regressions
pass, as do nine closure/projection tests and the 30-test geometric-closure and
revolution group. Non-default subset settings still expose separate failures.
The neighboring BAPL face now has the correct retained-node count but a different
frontier and control graph; shared wire healing is under investigation.

The combined analytic regression run after the closure change completed without
failures. The complete weldment custom-parameter discrepancy is isolated to five
ordinary cylinder faces in mesh 0, rather than the repaired holed cylinders.
The latest full gallery checkpoint is 20:56:43, separate from the 20:46:24
consolidated suite. Neither partial run constitutes final acceptance.

The neighboring BAPL face's first remaining divergence was a positions-only shared
edge override. Inverse projection reconstructed a nonmonotone parameter chain on
a closed source curve, causing an artificial degenerate wire edge. Shared B-spline
samples now require retained finite source parameters. If these are missing, the mesher
tessellates the boundary edge interval again. Its complete original face now matches all 166
retained nodes and 248 oriented triangles, including normals. The complete retained
frontier regression covers both corrected faces and passes. The projection module
was split by reference projection walk, analytic interpolation, and interpolation
solver responsibilities without changing its public exports.

The ad hoc midpoint split filters and standalone iso-midpoint insertion module
were removed. Owner refinement now follows curve tessellation's frozen initial
node-count prefix. A subsequent PCB regression exposed a missing prerequisite:
Shape traversal uses reverse surface-type ordering before pcurve insertion appends
owners. The common owner map now follows its stable surface buckets, retaining
traversal order within each bucket. The complete affected PCB model passes the
strict public comparison again. Focused prefix/order tests and both original BAPL
face regressions pass. Complete latest-source suites and galleries remain pending;
the older source checkpoint also exposes hose-fitting cylinder failures.

Opt-in global reference healing checkpoints isolate the custom weldment discrepancy
to global edge parameter alignment: it raises a shared vertex to 0.058238050376250294
working units before final vertex validation. A stored degree-one pcurve on the
short shared edge differs from JS's interpolated cubic; the first projection
selection difference is being traced. No tolerance override has been introduced.

The cylinder precision investigation also found a source-to-working round trip:
an unchanged face deflection was multiplied back into working units and exceeded
the retained reference value by one ULP. Preserving the original scalar unless healing
actually raises the threshold restores complete hose-fitting parity. The reference
range arithmetic regression now covers that full model too.

Reference requested-point projection diagnostics show that the weldment short edge
uses working precision 0.0583301, from its representation's declared uncertainty.
The JS document-wide minimum selected an unrelated representation's tighter
uncertainty. Topology now retains representation-local precision, including the
reference default for absent uncertainty; owner projection and tolerance measurements
use that scope and the six-significant-digit shape-process serialization. The two
owner pcurve deviations now reproduce reference 0.058020216361381403 and
0.058238050376250294. Four of the five custom face failures disappear; the remaining
face is conical. Default and inch whole-model imports still pass. Synthetic mixed
uncertainty contexts and varied working-unit precision tests pass, alongside the
focused reference cylinder/owner/bull/multiwire regressions. A complete strict gallery
is running against immutable source checkpoint 21:31:02.

The remaining custom conical face's first discrepancy is its transferred line
endpoint parameter. A working-unit projection was divided into source coordinates
and multiplied back before pcurve evaluation, increasing the parameter by one ULP.
That introduced a non-reference classifier minimum although its retained XYZ nodes
matched. Cone analytic edge sampling now retains that working arc-length interval
through line fitting and pcurve evaluation, following the reference STEP projection order.
The complete custom assembly and varied cone regressions are being checked.
Both browser galleries completed loading (68/68 PCB and 108/108 AP203); this is
recorded separately from the still-incomplete strict parity acceptance.

The complete weldment now passes strict public comparisons for default settings,
inch output, and absolute deflection 0.035/angular 0.41. A whole-assembly reference
regression covers all three parameter sets. The owner-order regression exposed
another phase distinction: transfer-time predecessor cuts must keep their healing
order, whereas curve tessellation uses reverse face ordering order. The common transfer
owner map now remains unchanged and the meshing pcurve pass sorts an independent
list. The affected complete model and 19 focused order/cone checks pass.

The first large Rear torus discrepancy was traced to a discarded stored pcurve.
Its wire-scoped line fitting result matches the original reference coefficients, but a
second independent projection of one circle rejects a different periodic branch.
The fallback then used canonical XYZ projection and corrupted the wire before
ordering/healing. Tessellation now consumes the retained owner pcurve directly.
The original face now has the reference 112 nodes and 182 triangles; six complete
subset comparisons pass across rigid placement, inch output, and custom settings.
Thirteen additional torus/analytic regressions pass. The original face also passes
the strict retained-node, oriented-connectivity, position, and normal comparison.

The next mixed circular/B-spline torus trims exposed two earlier projection
differences. STEP scales B-spline poles into working units before evaluating them;
pcurve construction then tests both source endpoints against constant-U isoline/constant-V isoline natural boundary
circles even when the complete curve is not an iso. The torus projector now replays
both operations, including analytic surface evaluation's circle frames and spindle-radius reversal.
All four captured 47-pole cubic pcurves match reference coefficient for coefficient.
Both original faces pass strict retained mesh comparisons (76/120 and 63/99 nodes/
triangles), and 18 placement/settings subset comparisons pass across all three
repaired torus trims.

An analytic circle on a geometrically closed B-spline support exposed an independent
difference between line fitting and pcurve approximation. The fit retains the endpoint UVs
unless periodic repair requests recomputation. Its approximation loop copies those
endpoints with an early continue and uses bounded point projection at C0-knot restarts.
The analytic projector now preserves that lifecycle and uses the existing reference
geometric-closure walk rather than relying on STEP's descriptive closure flags.
The original circular pcurve matches all 50 reference coefficients. Its complete
original face passes strict comparison with all 412 retained nodes, including 11
unused nodes, and all 742 oriented triangles, positions, and normals. Thirty-six
focused projection/torus tests and 11 varied reference compatibility tests pass.
Inch and custom-deflection subset acceptance remains incomplete and is recorded
separately from this default whole-owner-context result. The full galleries still
require further work; the preceding completed strict checkpoint passed 86/88 models.

The obsolete direct-ribbon and shoulder fallbacks have been removed rather than
moved: their refinement multipliers, extra-row quotas, control-pole-count seed
selectors, and UV candidate rejectors did not reproduce a reference algorithm. The
existing common B-spline wire/range/control replay already precedes these paths.
Shared B-spline owner polygons now use the common curve tessellator without the
three-edge/degree/control-net shoulder selector. The separate high-order/edge-count
condition that forced publication of an initial 3D polygon was also removed;
edges without an override use the common tessellator directly. Twelve focused
reference compatibility/structural checks passed after the fallback removal, and
the complete gallery comparison is being checked independently.

The next BAPL trim had 147 source frontier nodes versus 68 reference frontier nodes.
All stored pcurves and the NURBS range metric already agreed. The first divergence
was a straight edge: an independent XYZ-to-UV projection selected another branch,
then the old line-specific splitter inserted 79 extra points. Meshing instead
passes the retained 2D curve to its ordinary segment subdivision routine. Line edges
now use the same retained pcurve and generic midpoint-deflection splitter, with
working-unit line parameters and reference orientation. The original face passes
strict comparison with all 107 nodes and 144 oriented triangles, positions, and
normals. Six line comparisons across placement, inch output, and custom deflection
match the original reference edge points exactly; another 24 focused tests pass.

The subsequent full Rear face audit reduced used-face mismatches from 37 to 14.
Two further mixed torus trims also pass strict mesh comparison, and their complete
138- and 95-event surface insertion histories match reference without another fix.

A shared planar cut exposed pcurve lifetime across transfer and topology replacement. Reference
retains one original 69-pole cubic on both replacement edges; projecting each
shortened source interval produced different cubic/linear curves. Shared topology
now retains its original projection bounds, and B-spline wire preparation creates
those pcurves before evaluating the cut intervals. The retained coefficients match
reference exactly on both pieces. The residual position drift was traced further to
the planar owner's pole projection: geometric projection first projects the 3D poles onto
the plane before curve projection converts them to UV. The same reference-derived helper now
serves transfer and meshing. It matches all 99 captured UV samples on three curves,
and the resulting cut parameter matches reference exactly. The complete original
B-spline face passes strict comparison with 131 nodes and 196 triangles, positions,
and normals. A reference regression compares both retained cubic curves and the exact
shared cut parameter. Ten planar-transfer/intersection checks also pass.

Further reference-first projection work on 2026-10-19 traced cached revolution
endpoints into Newton surface projection. Its enlarged natural bounds,
residual checks, and independent point projection fallback are now retained. Circular
revolution trims also use line fitting's four probes and periodic repair rather than
an endpoint-slope unwrap. Three original Rear faces pass strict complete retained
mesh comparison; 24 subset comparisons exercise four revolution trims across
rigid placement, inch output and custom deflection.

A skew torus meridian exposed line fitting's degree-one B-spline result when UV chord
length differs from the source parameter span. The retained pcurve poles match
reference exactly, and the original face now passes with 32 nodes and 42 triangles.
The varied-input regression additionally exposed circle tessellation reading the
source-coordinate bounding box budget instead of the already retained reference
working scalar. Both circle tessellation and torus range steps now honor that
scalar while its provenance identifies the active request. All 24 torus cases
pass, including the skew trim under an explicit transfer uncertainty.

Another torus discrepancy came from the pcurve fit's boundary-iso branch bypassing
its cache assignment. Its periodic walk must therefore center samples before
interpolation, even if line fitting previously matched a cached endpoint. Correcting
that lifecycle reproduces every coefficient of both captured 25-pole cubics and
clears the original face. The refreshed full Rear audit has 9 differing used-face
meshes versus the previous 14; after that audit, the remaining meridian face also
passes strict comparison in its original assembly context.

That meridian requires isocurve detection after line fitting rejects a seam-discontinuous
chord. The generic line-revolution fallback compares natural boundary isos,
retains the selected endpoint parameters, uses Newton surface projection with extrapolated
UV hints, and interpolates the reference uniform lattice. Every one of its 25 poles
matches reference. Inch output required unit direction transformation's normalization after the
iso-line rotation. The old mixed-cone fallbacks (narrow-strip thresholds, fixed
rail layouts and selected unused-node pruning) have been removed; all such faces
now enter the common retained-pcurve frontier. Fifty-nine related reference cone
and structural checks pass after that removal.

The extrusion investigation found an independent lost-parameter bug: unmatched
shared XYZ samples were reprojected instead of evaluating the owner pcurve at
the retained shared-edge parameters. Restoring those parameters recovers the
missing original face's 115 nodes and 192 triangles, but the extrusion graphs
still differ. A second heuristic that selected extrema from left seam rows has
been replaced with the reference bounds over retained pcurve samples. Reference-working
replay remains under investigation; injected reference UVs are used only in external
diagnostics, never as production data.

Opt-in reference point projection diagnostics now expose requested torus projection results.
All 46 captured source projection probes match reference exactly. The rebuilt
instrumented oracle passes 11 topology/ordinary-output preservation checks.
Both browser galleries completed (68/68 and 108/108 cards) without import errors;
this is distinct from complete strict mesh acceptance. The last completed strict
whole-gallery checkpoint remains 86/88. Rear and BAPL still require work; the
BAPL short replacement pcurve needs reference pcurve parameter alignment repair rather
than a per-model adjustment. No complete current-suite pass is claimed.

The extrusion working-unit replay now passes both original assembly faces with
115/192 and 117/194 retained nodes/triangles and identical oriented connectivity.
The common STEP line-direction transfer replaces the extrusion-only normalization,
and stored straight pcurves retain their original working coefficients and UVs.
The range/splitter/filter/controller run on scaled poles and retained working UVs.
Seven varied extrusion regressions and the new complete-owner reference regression
pass. Some final accumulated normals still differ in their last float32 bits
(maximum vector distance below 7.1e-8); complete bit identity is not claimed.

The two remaining spherical trims had accurate topology but boundary-position
drift up to 8.2e-7. Their local circle-range resolver omitted the meshing settings,
so it projected in document coordinates and used the wrong physical coincidence tolerance.
Passing the working settings reproduces all six captured intervals exactly.
Both original faces now pass the strict comparison, with 13/13 and 28/36 nodes and
triangles. A code-owned near-seam sphere fixture exercises an angular displacement
inside declared inch uncertainty across placement and three output/deflection
settings; all six cases pass. Thirty-three existing spherical checks also pass.
The four still-known Rear differences are two circle-basis revolutions, one planar
face and one B-spline face; this list awaits the next complete updated audit.

Requested-endpoint shared parameterization diagnostics now expose the reference sample
correspondences, endpoint tangents, scalar cubic map, interpolation checks and
approximation budgets. BAPL's short replacement invokes the actual fallback
adaptive approximation branch with maximum degree 11 and maximum 40 segments after checked
repair attempts fail. These are reference algorithm limits, not output quotas to
copy into the mesher. The diagnostic request guard avoids any additional curve
evaluation during ordinary import. The rebuilt diagnostic oracle passes all 11
ordinary-output/topology preservation checks. Repair is not yet ported to JS.

The first shared parameterization implementation stage now reproduces the reference reader's scalar
change-of-variable interpolation exactly: all 29 knots and 25 poles match the
first captured original repair attempt. This is an algorithmic foundation only;
it does not yet change production pcurve repair or resolve BAPL's remaining mesh
differences. The near-seam spherical regression was also checked against the
preceding frozen source: four of six cases fail before the working-range fix and
all six pass afterward. The combined current projection regressions pass 57 tests.

The next planar first divergence was the order of wire loop repair
versus reversed-bound composition. Ordered wire data visits the composed wire
before wire loop detection collects branch vertices. Replaying that sequence changes the
first physical edge without selecting a model fingerprint. The original assembly
face 388310 now passes with 276 nodes and 283 oriented triangles; all rendered
float32 positions and normals match. Seven planar loop/split-wire checks pass,
including reversed source loops and reversed bound occurrences. Three known Rear
faces remain: two circular-basis revolutions and one direct B-spline surface.
The shared parameterization scalar-map test now selects diagnostic points from reference healed
vertices and their reference tolerances, and passes against an actual reference repair.

Circular-basis revolutions now use distance extrema on a surface of revolution/analytic point-to-curve distance extrema projection,
Newton surface projection for cached endpoints, line fitting's four probes, retained straight
pcurves, and the existing reference range-splitter/Watson control replay. Both
original assembly faces 375190 and 375340 pass the strict used-face comparison
with 58 nodes and 74 oriented triangles each. Some accumulated normals still
differ in their last float32 bits; this is not bit-identical normal acceptance.

Varied code-owned circular meridians exposed two additional general first
divergences: a surface of revolution uses the generic
33-by-33 surface grid, and face repair corrects a single reversed wire before
shape traversal orders and allocates it. The generic support-bounds path now covers
circular bases, and retained pcurves determine outer boundary classification by signed wire area, reference
wire order, mesh repair ownership and tolerance-based UV registration. Nine
synthetic comparisons pass across phases, reversed bounds, rotated/scaled frames,
periodically trimmed bases and default/inch/custom-deflection output. Reference
topology diagnostics additionally expose revolution provenance and natural bounds.
The inspected periodic trim ends at 5.635405699485787 rather than the raw STEP
parameter 93.6; circular/elliptical trimmed-curve descriptors now apply reference
periodic interval adjustment and declared angle units before exposing their domains.

The final known Rear used-face divergence came from the pcurve fit's retained
line fitting endpoint handoff. Reference assigns that endpoint to p2d before the early
continue; the next interior projection starts there without extrapolation. The
JavaScript analytic-on-B-spline walk incorrectly left its seed at (0,0). Calling
compiled TraceBSplineSurfaceNewton with both seeds reproduces both competing
values exactly. After preserving the cached seed, all 25 poles of edge 427290
match reference, and face 396590 passes with 34 nodes and 38 oriented triangles,
including matching rendered float32 positions and normals. The subsequent whole
Rear model audit passes against checked-in WASM: 40 meshes, 86,635 triangles and
72,633 retained vertices. This does not make every double normal bit-identical.
Twenty related analytic projection checks pass. The circular revolution suite
now also includes a reversed face with its reversed bound: 12 cases pass.
Both browser galleries completed again (68/68 PCB, 108/108 AP203) without page
errors; Rear's browser card reports no face or boundary mismatches across 2,565
faces. The browser's loose comparator is separate from the strict whole-model
acceptance above. The completed strict default gallery run passes 87/88 models;
BAPL remains the known whole-model failure.

The shared parameterization repair now follows reference through its complete C1 path.
The initial 23 correspondences, endpoint speed ratios, all seven scalar-map
interpolations (25 through 1002 poles), every map check and both midpoint-growth
passes agree with compiled the comparison build. All 508 polynomial approximation attempts match
reference Jacobi coefficients, selected degree and independent U/V error bounds.
The six assembled checked/fallback curves also match every reference knot,
multiplicity and pole; the final repaired curve has degree 10 and 362 poles.
These sizes are consequences of the reference algorithm, not target counts.
The endpoint surface adaptor follows surface span selection at the curve endpoints trimming and surface parameter boundary test's
local derivative path, including knot-side selection outside a natural bound.
Unsupported global point-to-curve distance extrema, C0 approximation and degenerate endpoint
trimming branches preserve the original representation pending their reference ports.

Planar split serialization now retains shared parameterization=false, allowing recipient
B-spline owners to compare their retained pcurve with boundary construction's repaired copy.
Edge repair's original/copy validation uses its separate weighted stations and
margin. This path is integrated into shared-wire preparation before intersections.
The meshing trace proves that all 37 surface-node insertions of the first BAPL
repair agree with reference before the batch-end constraint step. The previous
JavaScript replay omitted constraint enforcement after Delaunay vertex insertion. Reference calls it
after both range-node and deflection-control batches. Restoring those calls makes
face 15963 pass the strict rendered comparison: 121 used vertices, 196 oriented
triangles, no unmatched attributes or connectivity, identical float32 positions
and normals. The subsequent full BAPL used-face audit reports 224 differences,
down from 226; this is partial progress, not whole-model acceptance.

The unused structured-row and pre-control diagonal-prescription modes were
removed from refinement orchestration. They prescribed connectivity from row
patterns rather than replaying reference constraints and Delaunay predicates.
Five synthetic independently parameterized line/quadratic comparisons pass the
reference correspondence, map, tangent and composed-approximation checks. The earlier
four-file foundation and diagnostic-preservation run passed 12 tests. A fresh
consolidated suite, strict gallery run and focused owner regressions are running;
the previous source-suite snapshot remains separate evidence and has failures.


The following tolerance divergence was isolated at face 17593. Reference bends the
first pole of one retained linear pcurve and the last pole of its neighboring
cubic to their midpoint. The previous JavaScript gap check used a global
projection estimate of 0.00026092098188287957. The reference reader's actual retained-pcurve
validation yields 0.000024972378801587303. Wire healing now carries mutable
transferred edge/vertex tolerances and updates them from the retained adaptors,
including accepted bends, in owner transfer order. Same-parameter validation and
candidate-bend validation evaluate B-spline supports outside their natural UV
bounds, matching geometry evaluation rather than clamping projection residuals. The
independent extrapolation regression exercises three shifted parameter domains
against reference evaluations. Face 17593 now strictly passes with 193 used vertices
and 325 triangles; its rendered float32 positions and normals match. Face 15963
continues to pass. Six focused owner/validation checks pass. The full BAPL audit
now reports 222 used-face mismatches; most are planar and conical owners, with six
B-spline surfaces still differing. This remains incomplete parity.

The removed diagonal prescriptions occupied 717 lines. The remaining range
scaling and scaled constrained-triangulation responsibilities were split from
precontrol-and-scale.mjs without changing their computations. The three modules
are 775, 581 and 350 lines; 12 focused range/refinement checks pass. Two older
ruled/classifier modules still exceed the repository line limit. The completed
235119 source snapshot ran 2500 tests: 2459 pass, 32 fail, four skipped and five
todo. Those failures include stale count expectations, trace subprocess checks
and the line-count guard; current snapshots have separate running verification.

Reference STEP transfer projects hyperbola and parabola vertices through
curve projection solver and analytic point-to-curve distance extrema, rather than using the
analytic curve evaluation ordinate formula directly. The JavaScript path now reuses the reference
quartic/cubic root implementation, plane projection, minimum selection and
precision fallback. Reference synthetic checks cover both conics across frames,
length scales, signed parameters and off-curve offsets. A new reference diagnostic
also evaluates pcurve construction's actual planar pcurves; twelve projected conic
frame/scale comparisons pass. Hyperbola projection scales radii by projected
vector magnitudes, unlike the existing ellipse translated-axis-point path.

Planar conic wires now preserve the tessellator parameters and their generated
pcurves through reference wire allocation and Delaunay replay. Face 19968 passes
strict positions, normals and connectivity, with identical rendered float32
attributes. An immutable full BAPL face audit now reports 63 differences,
compared with 222 before these changes: 40 cones, eight revolutions, seven
planes, five B-spline supports, two spheres and one cylinder. This is partial
progress. New noisy-endpoint cap checks exposed an additional reference adjacent
intersection tolerance contribution to relative deflection; four new cases
remain failing while that first divergence is investigated.

A nonempty generated range-node list must still call Delaunay vertex insertion when the face
classifier rejects every point. The empty accepted batch consequently reapplies
constraint enforcement. Face 17924 now strictly matches the reference reader's four triangles and
nine used nodes; the neighboring face 19786 still diverges earlier in retained
singularity-edge endpoints and wire ordering. The initial hypothesis about resampling before singularity creation did not
change the failing face and was reverted. Raw ordered-chain diagnostics were
added to locate the actual first divergence against reference wire ordering.

The nearest-period frontier correction reduces the immutable BAPL audit further
to 37 differences. Cones 20251, 20558 and 21159 strictly match reference positions,
normals and connectivity after retaining mesh repair UV ownership rather than
reprojecting an endpoint and shifting it outside its narrow trim interval.
Both browser galleries were refreshed: AP203 completed 108/108 cards without
import errors; the PCB refresh reported a source import failure for SMD-1004S,
which is being isolated with the same reference comparator.

Reference two-dimensional wire ordering inputs identified the B-spline orientation
omission directly. Face repair's one-wire path calls outer boundary test
and signed wire area; JavaScript returned false for every one-wire reversal. The generic
signed-area implementation is now shared by planar and B-spline orientation,
with reference curve sampling budgets. Generated singularity edges retain their
normalized 2D line and evaluated endpoint parameters. Face 19786 now strictly
matches the reference reader's empty mesh; 15963, 17593 and 17924 still pass unchanged. A stale
test that explicitly required skipping one-wire orientation was replaced with
both face senses and both winding directions, following the reference source.

The conical projection path now accepts the other analytic conics through the
existing line fitting and cubic interpolation algorithms. Reference pole traces match
all checked retained representations, with residual differences at most about
2e-13. Synthetic reference tests exercise conical hyperbola/parabola projection in
three domains and three unit scales. The conic's shared 3D polygon also visits
its actual nonplanar owner pcurves for segment subdivision checks.
A further first divergence was in curve sampling line detection: reference probes at least
the specified minimum number of points, whereas JavaScript used degree + 1 or three. A four-point
conic floor must participate in that test before selecting the linear branch.
Restoring that rule reproduces the reference reader's five-point curved walk on the affected
hyperbola trims. Faces 21052, 23001, 23108 and 28104 now strictly pass. Sixteen
focused projection, singularity and orientation checks pass. Fresh immutable
whole-gallery and BAPL audits are running; completion is not claimed.

The analytic-wire replay now applies wire registration / wire order check to every analytic support before sequential mesh repair endpoint joining. Reference traces identified cyclic start-edge changes as the first divergence on conical trims; retaining the reference order fixes six remaining cone faces under the default parameters and the absolute-deflection interior lattice on another face. Unit-variation regressions locate reference faces geometrically because reference and JavaScript shell traversal order both change with transfer units; full node positions, normals, and oriented connectivity remain the assertions.

General B-spline-meridian revolution work now follows distance extrema on a surface of revolution / surface distance search rather than alternating closest-curve guesses for generated pcurves. The reference diagnostic accepts arbitrary B-spline meridians and rotation axes; polynomial degrees 3, 5, and 11 in two length scales pass projection and cached Newton comparisons. Boundary parameter subdivision now obtains grain from reference adaptor U/V resolution and clamps the metric to natural support bounds. One original owner reaches the reference vertex and triangle totals, but its graph still differs; this is pending work, not parity acceptance.

Projection at a surface singularity is now shared by analytic and B-spline projected trims. Reference selects singularities by their 3D gap and transfer tolerance, even when the projected endpoint misses the natural UV boundary by more than parameter tolerance. Applying that repair before cubic interpolation makes three additional original-owner faces pass strict reference positions, normals, and connectivity. The fourth bounded-surface face still has two differing control points and is under investigation.


## Global healing stage and remaining revolution topology (2026-10-20)

- The immutable gallery audit after the universal wire-order and revolution work completed at 87/88 models. BAPL remains different; this is not complete-gallery acceptance.
- Shared planar/cylindrical B-spline trims now retain the reference STEP endpoint projection parameters. The remaining cylinder owner passes joint positions, normals and oriented connectivity.
- Reference wire gap detection logging establishes that a shared vertex has tolerance 0.0023147284195306648 during lacking-pcurve repair, whereas the later global parameter alignment pass raises it to 0.022001367925199265. Parameter alignment is disabled during wire repair by default. The global alignment pass runs after face repair. JavaScript now follows that ordering. The previously skipped midpoint bend and three adjacent singular owners pass strict rendered-face comparison. Parameter alignment on shared cuts and retained-pcurve regressions pass (9 focused tests), and the new five-owner regression passes.
- Revolution range-node candidates now use the existing reference trim classifier / 2D polygon classifier tolerance semantics. The complete range lattice reaches classification instead of an ordinary polygon prefilter. All 44 focused projection, classifier and circular-meridian checks pass. The two inspected B-spline-meridian owners still differ in triangulation despite matching rendered positions and counts; no exact parity claim is made for them.
- A fresh source suite is running with bounded concurrency. A prior frozen source suite was superseded before completion; it must not be reported as a completed pass.

## Reference endpoint evaluation and tolerance repairs (2026-10-20)

The default BAPL rendered-face audit now reports zero differences under the
repository comparator (position tolerance 1e-9, normal tolerance 1e-6, oriented
connectivity). This includes the eight B-spline-meridian revolutions, two mixed
spheres, and the remaining planar trims. Binary-identical attributes and parity
for every parameter setting remain separate, unfinished acceptance criteria.

The revolution extrema seed lattice must extrapolate the B-spline meridian
outside its natural interval, as curve point evaluation does. The former call
passed an unsupported option to a clamped evaluator. Natural boundary endpoint
projections now follow isoparametric curve test, including partial
endpoint hits. Spherical trims run reference line fitting before cubic interpolation,
insert missing pole edges, and preserve separate UV identities at coincident
physical poles. Local curve continuity maps continuity above C3 to
CN, so a nonperiodic high-continuity curve exposes one CN interval rather than
every polynomial knot. Reference diagnostic tests cover degrees, multiplicities,
trimmed domains, and length scales.

Planar transfer repeats 2D unit direction normalization when constructing the projected
conic frame. Open inner wires still allocate frontier nodes but do not contribute
to the reference classifier or range splitter. Circle endpoint transfer now uses
the reference circular projector and its endpoint precision rule. Adjacent
line/hyperbola and line/parabola intersection repairs follow the tolerance-first
branch of intersecting edge repair and its nine-station
local deviation calculation check. Seventeen cap tests pass, including reference edge
tolerance comparisons across ten combinations of conic kind, trim, orientation,
and units. No target vertex or triangle counts enter production behavior.

The completed whole-gallery snapshot before the latest vertex-tolerance repair
passes 86/88 models. It exposed a missing vertex tolerance correction
stage before lacking-pcurve repair: retained pcurve endpoints raise vertex
tolerances while edge shared parameterization tolerances remain unchanged. Replaying that
stage restores `ph4m3-st`, while preserving BAPL's zero-difference face audit.
`rear` still differs on one B-spline face and is being traced. Both browser
galleries completed all cards without import errors (68/68 PCB, 108/108 AP203).
The latest bounded source suite is running; neither full-suite completion nor
complete-library parity is claimed.

## Complete default gallery and remaining generalization (2026-10-20)

The immutable shared-tolerance snapshot completed the strict audit at **88/88
models**, including hierarchy, face spans, retained unused nodes, positions,
normals, and oriented triangle connectivity. The missing tolerance-only
wire gap repair branch now propagates its `1.001 * inctol` vertex update to later
owners; accepted bends likewise update shared edge and endpoint tolerances.
The formerly differing rear face now has identical float32 normals and a maximum
double normal distance of 1.7e-16. Three assembly-context healing regressions pass.

The eight B-spline-meridian revolutions now also have identical float32 normals;
their remaining double normal differences are below 3e-16. Reference replay located
the residual divergence in recycled link allocation: the initial Delaunay frontier
must run constraint enforcement before auxiliary-element removal and unattached link removal,
even when the final boundary triangle graph is unchanged. Rejected line fitting
probes retain their endpoint state, recompute flag, and cached periodic branch
through the approximation walk, instead of independently reconstructing them.

Baseline circular-rail count tiers (including fixed full-circle counts and
quarter-arc floors) were removed. All rail aliases now use the actual
curve tessellator/curve sampling circular deflection budget, four-point conic
minimum, and working-unit linear tolerance threshold. A new fixture-independent reference
diagnostic verifies 192 combinations of radius, span, unit scale, precise-budget
state, and minimum length. The closed-edge utility test now checks the reference
parameter count, including both seam parameters, instead of confusing segment
count with the unmerged tessellator point array. Twenty-six circular and utility
tests pass. Reference polygon predicates were split into their own module without
changing their implementation; nine focused polygon/link tests pass.

These latest changes have fresh complete-gallery audits running for default and
inch output units. The completed 88/88 result above predates the final circular
generalization and revolution rounding fixes. Bounded full-suite verification
is still in progress; a complete current-suite pass is not yet established.

## Inch-output first-divergence repairs (2026-10-20)

The complete default-settings audit after the universal circle and revolution
changes passed all 88 models. Both browser galleries completed (68/68 PCB cards
and 108/108 AP203 cards) without errors. This result predates the two further
repairs below; fresh default and inch audits are running.

The inch-output audit exposed a first divergence in the transferred shape-box
gap. A derived source-coordinate edge tolerance scaled below working-unit
linear tolerance. Reference STEP face construction constructs
faces at linear tolerance and shape bounding box expansion retains that floor when enlarging the
box. Preserving it makes the working deflection budget exactly equal to the
reference trace and removes the shared B-spline boundary-position differences.

The remaining small B-spline faces diverged at
point-to-surface projection: reference point-to-surface distance extrema returned no roots
and used `Isocurve projection` from the natural-domain midpoint. JavaScript instead ran
an independent coarse search after its reference extrema replay also returned no
roots. Replacing that extra search with the reference reader's iso fallback reproduces the
traced endpoint UVs, including the reference residuals. The full 270-face `0805`
inch comparison now has no differences in positions, normals, retained nodes,
or connectivity. No model selection or tuned count was added.

A generic `traceValueOfUv` option on the existing reference B-spline diagnostic
exposes the actual point-to-surface projection result. Sixteen synthetic
point projections across rational/non-rational bicubic surfaces and four
coordinate scales match the reference UVs bit for bit; eight exercise extrema
failure. Dedicated regression tests cover these cases, the target-unit box
floor, and the complete inch-output import. Full suite completion remains
outstanding; the earlier full-suite jobs use older frozen source snapshots.

## Remove superseded cylinder row templates

The mixed-cylinder and ruled-face fallback trees still contained topology
fingerprints, prescribed ten-node/19-node gates, fixed circular budgets, and
row-diagonal layouts. The generic reference cylinder frontier already ran before
these branches. Removed those alternate algorithms entirely, preserving the
internal mixed-cylinder export as an alias of the reference frontier. This removes
roughly 3,400 lines rather than moving the heuristics to new files.

Triangle collection returns no triangulation when the
accepted domain is empty. A successfully replayed cylinder wire now marks that
result complete, so dispatch does not refill it through older fallback routes.
Focused cylinder checks pass (7 mixed/placement tests plus 39 periodic, multiwire
and repository checks). The 1000-line source guard passes after removing the
fallback trees. A further direct-entry reference comparison is running.

A fresh consolidated `npm test` uses the 03:03:44 frozen source snapshot with
these removals and both inch repairs. The older source-only snapshot reached
the rear-model 120-second timeout while multiple heavy audits were running;
that result is not counted as a geometry mismatch or a passing suite.

### Additional diagnostic boundary case, not repaired yet

An exploratory synthetic cylinder with coincident or sub-linear tolerance separated
closed rails exposes another pre-existing gap. Reference transfer may split it
into multiple empty faces; JavaScript reaches frontier registration with a
zero axial range and rejects non-finite cell sizes. Reference
node insertion setup checks
parameter range validation before allocating the vertex registry, and
parameter range adjustment requires both physical spans to exceed
parameter tolerance. Complete parity also requires the earlier
shell assembly component/face grouping, so no arbitrary empty-mesh
count, geometry threshold, or catch-and-ignore fallback has been added.
The existing varied nonzero-height cylinder regressions still pass.

## Further absolute-budget first divergences

The 03:03:44 absolute-budget audit uses linear deflection 0.035 and angular
deflection 0.37. It exposed additional cases beyond the default-setting gallery.

* `RVE-6.3-7.7`: reference mesh repair amplifies a shared straight edge after a
  planar wire intersection. Its three retained parameters follow
  linear curve sampling, including span/minimum point count. The
  JavaScript planar replay only resampled circles and B-splines. Adding line
  amplification and reusing those physical working parameters removes all full
  public-face differences at these settings. Four whole-import unit/angular
  variants pass, as do the existing seven amplification checks.
* `SMD-1004S`: reference NURBS grain filtering receives two V parameters closer
  than minimum mesh size. It compacts them to one and unconditionally appends that last
  value, retaining a duplicate. JavaScript bypassed filtering arrays of length
  two. Applying the reference mandatory/candidate passes to all nonempty lists
  removes every face difference at the reported millimetre settings. The later
  working-unit replay repair below also resolves the expanded inch coverage.
* Explicit zero relative linear deflection now reaches the reference one-millimetre
  fallback rather than the omitted-parameter default ratio. Nine full imports
  across zero/negative/tiny ratios and millimetre/inch/foot units match checked-in
  WASM. The corresponding two regression files pass.

The same absolute audit also reports `bull`, `jack_in_the_box` and
`moon_buggy_asm` differences. Their full face-level outputs have been captured.
The latest full suite and gallery snapshots predate the line-amplification,
zero-ratio and parameter-grain repairs above. They must not be reported as
validation of these later changes.

## Completed healing tolerances and transferred extrusion replay

The `bull` divergence starts after the shared parameterization pass. A later
owner raises an edge tolerance to the exact reference value, but meshing still
reads the earlier estimate. Publish the final monotonically increased edge and
vertex tolerances after the connected healing component completes, and derive
each incident face's maximum shape tolerance from those completed maps.
Maximum face tolerance runs after healing in reference. The full
absolute-budget model now matches; nine tolerance/healing regression tests pass,
including default, millimetre and equivalent inch budgets.

Closed extrusion replay previously measured source-unit poles and V coordinates,
while surface parameter subdivision, NURBS filtering and control consume
transferred geometry. Share the working-geometry conversion with open extrusion
strips and preserve the exact retained pcurve V values. Periodic translation must
also shift the retained working pcurve coefficients. The inch trace now has
bit-identical range lengths and filtered interval parameters; the full SMD
comparison has no differences. Four extrusion regression tests pass, including
the millimetre/inch coarse-grain variants.

An analytic ellipse rail also discarded its retained curve parameters and
reprojected sampled XYZ. Reference curve tessellation instead evaluates the stored
pcurve at those parameters. Reuse the existing generic analytic pcurve projector
and retain polygon parameters. Its reference straight-line test exposed missing
ellipse basis derivatives; implement second- and third-order ellipse evaluation axis/radius products
so it selects the same line representation. The full absolute-budget jack model
matches. Expanded representation and whole-import tests are running.

## Reference extrusion projection and periodic healing stages

The generated-pcurve diagnostic `TraceExtrusionCurveProjection` constructs a
reference extrusion and returns its projection lattice, interpolated poles and
adaptor evaluations. It accepts geometry descriptors rather than model labels.
The corresponding regression now matches every interpolation pole exactly at
working scales 1/25.4, 1 and 500. This required preserving working V through the
solve, using Newton surface projection continuation and its global-projection fallback, and
running closed-axis correction after the raw projection walk. Projection from the previous UV's
gap increase also triggers Isocurve projection; its reference five-iteration alternating iso
projection is now shared by analytic extrusion continuation. The final root
divergence was the operation order in
trigonometric residual and derivative and its unsuccessful-Newton policy.

A separate transfer-only reference trace confirmed that periodic wire shift correction joins a closed
one-edge wire to itself, then centers its pcurve. Both coefficient transforms
must be retained even when their translations cancel. Reusing that reference join
and centering replay makes all 135 stored poles match exactly in the traced inch
extrusion and restores its reference 351-node/592-triangle graph. These transforms
are driven by the oriented periodic endpoints and natural surface range.

The `moon_buggy_asm` absolute mismatch was an analytic extrusion sent through
rail stitching. Its reference mesher uses the stored ellipse and connector pcurves,
the common extrusion range metric and constrained frontier. The extrusion replay
now accepts analytic rails, projects transferred geometry, and preserves the
endpoint-cache probes. All four traced pcurves and the range lengths agree with
reference. The full assembly has no face differences at 0.035/0.37; a new regression
also covers default, equivalent inch and changed coarse/angular settings.

Eight focused extrusion/repository checks and 39 ellipse/cylinder checks passed.
The 03:57:42 frozen source has a fresh source-only suite and default-gallery audit
running; it predates the final open-analytic-extrusion addition. The older
03:03:44 consolidated suite has reported a rear-import timeout and additional
isolated conical, toroidal and pcurve regressions, which still require reference
comparison. Its inch gallery completed at 77/88. Its absolute gallery additionally
reported `moon_buggy` and `ph4m3-st` after the initial five failures. These older
results are not acceptance of the current source. Complete current-source suite,
gallery and expanded-parameter acceptance remains outstanding.


## Stored B-spline edge range alignment representation and lifted extrema (2026-10-20)

The 03:57:42 immutable default gallery completed at **88/88**, before the final
open analytic extrusion change. The subsequent 04:07:08 rerun cleared RVE, SMD,
`bull`, `jack_in_the_box` and the moon-buggy assembly at absolute 0.035/0.37.
Its inch rerun cleared SMD and the moon-buggy assembly; nine other prior failures
remain. These statements identify their source snapshots, not current completion.

The remaining absolute `ph4m3-st` face first diverged at the sixth interior seed:
an opposite diagonal across four identical lattice nodes changed later deflection
centers. The original stored STEP pcurve was being evaluated through a mapped
parameter instead of reference curve range alignment's segmented and reparameterized
B-spline. Reference edge projection uses the general lifted-curve extrema
search, including `curve-on-surface interval count(C2)` surface-knot
crossings, rather than endpoint-seeded Newton alone. Opt-in reference diagnostics
now expose projected trim ranges and lifted adaptor first and second derivatives states. All 199 traced
state fields for the selected projection agreed exactly once the cached adaptor
was used; matching the reference continuity break restored its exact trim root.

The shared extrema search also retains the curve analysis comparison against
both finite endpoints. Reference B-spline reversal keeps the endpoint knots and
accumulates reversed compact inner spans; reflecting every expanded knot as
`first + last - knot` introduced an observable endpoint ULP and another diagonal.
These are generic interval, knot and projection rules, without fixture dispatch.

The entire public model now passes strict reference comparison at absolute
0.035/0.37. Four settings (default, absolute, equivalent inch, changed coarse and
angular deflection) pass for the holed face and two structurally different sibling
faces. Fourteen stored-pcurve compatibility/regression checks pass. A fresh
immutable complete-gallery rerun is in progress. Source-only and consolidated
suite acceptance is still outstanding; the older consolidated run finished with
31 failures, including obsolete imports of the deleted targeted cylinder sampler.
Those tests now call the universal reference cylinder frontier; their assertions
remain intact, and one finer-deflection connectivity failure still needs tracing.


## Meshing-only edge degeneration and periodic extrusion seam endpoints

A reference trace distinguished `edge degeneracy flag == false` from
edge flag validation' later meshing flag. For a closed edge,
that routine sums twenty consecutive 3D chords and compares their length with the
shared vertex tolerance. Edge construction's generated seam calls 3D edge curve reconstruction
with at least 1e-5; vertex tolerance correction propagates it to incident vertices. The JS
shape tolerance map now includes that propagation at geometrically incident
existing seam vertices. Degenerate circular polygons retain only their physical
endpoint parameters, and an empty planar cap is marked complete so fallback
triangulation cannot refill it. Complete strict inch audits of both clevis models
pass; the regression also compares the full first model in mm, inch and foot.

The 04:32:42 immutable default gallery completed at 87/88. Its sole remaining
model was `jack_in_the_box`, whose periodic analytic extrusion face had seven
normal/connectivity differences despite matching counts. The first divergence
was its seam: reference reads the stored projected analytic pcurve, whereas JS
reprojected the 3D endpoint. Reusing the stored pcurve gives the exact reference U
cut and restores strict selected-face parity, including all 1363 nodes and 2646
triangles. The periodic extrusion controller no longer has a 5000-node quota or
a sixteen-pass limit; it uses convergence and the documented eleven passes.
A complete rerun is still required after these final changes.

The 04:34:36 consolidated suite is running against its frozen source, before the
meshing-only degeneration fix. A source-only run started against the later
04:42:51 snapshot; the superseded 03:57:42 source-only run was stopped. Three
focused checks (repository module lengths, closed-edge degeneration, and stored
B-spline pcurves) passed before the last extrusion seam change. Seven previously
failing inch models remain after clearing SMD, the moon-buggy assembly and both
clevis models; their latest complete recheck predates the last extrusion seam fix.

## Transferred tolerances, composed-wire budgets, and toroidal seam ranges

The 05:00:18 immutable default-gallery audit completed at **88/88** after the
extrusion direction/working-coordinate corrections. Reference topology diagnostics
now expose the actual extrusion direction through surface evaluator, including
rectangularly trimmed supports. STEP vector normalization and occurrence
transformation reproduce the traced global direction exactly. Periodic extrusion
control also runs on transferred geometry and preserves small V residuals.

The generated-seam tolerance has a second effect on cones: conical range subdivision and
seam refinement consume the face budget, which can exceed the edge budget.
Using that budget cleared the complete inch `4pinplug` comparison. Full strict
regressions for both clevis models and `4pinplug` pass in mm, inch and foot.
Lifted B-spline projection now retains the existing bounded surface-evaluation
cache across the complete operation; all 199 reference derivative fields remain
exact, and stored-pcurve/periodic-extrusion/closed-edge regressions pass.

The inch `SOT-23` difference first appeared in a deflection-control insertion:
one retained interior point moved, affecting seven area-weighted normals. The
cause preceded triangulation: an endpoint-chord tolerance estimate differed from
the retained pcurve's reference adaptor measurement. Measuring the straight pcurve
with edge validation's 23 working-unit samples reproduced the reference shared
edge tolerance exactly (1.6118179524887717e-5). That tolerance widens the global
3D bounding box, so its low bits change every relative edge budget. The full model now
passes in mm, inch and foot, at both default and changed relative/angular budgets.
Four focused compatibility tests, including this six-setting regression, pass.

For inch `valve`, opt-in reference face-deflection diagnostics show the sequential
edge-to-wire-to-face average, including both occurrences of repaired seams and
all split replacement edges. Averaging the original STEP edges or source-unit
budgets loses reference rounding. The reconstructed physical wire now supplies that
working-unit average to cylinder/cone range splitting. Complete `valve` checks
pass in mm, inch and foot at angles 0.5 and 0.37; the nine existing clevis/cone
unit checks also pass.

For inch `chair`, the inserted latitude's rational B-spline must be constructed
from the transferred torus before its poles are formed. All traced seam poles,
weights, and retained curve sampling parameters then match reference exactly. Retaining the
working descriptor also avoids a divide/multiply round trip in other accepted
toroidal isolines. The last differing face used the repaired rectangular support's
stored endpoints: parameter range update subtracts those endpoints,
whose span can differ from 2*pi by one ULP. Carrying those bounds through range
and seed generation restores complete inch parity. The expanded full-model
mm/inch/foot and angle checks, plus varied synthetic/shared-owner regressions,
complete with **33 tests passing**.

The 05:06:05 full/source-only runs were superseded without a completed acceptance
result. Fresh `npm test`, `npm run test:src`, and complete default-gallery
checks run against the immutable **05:30:17** source/test checkpoint. A separate
inch rerun checks the remaining prior failures (`jack_in_the_box`, `rear`, and
`st203-bapl`). Their outcome is still pending; no complete parameter-matrix or
suite acceptance is claimed. Both requested browser pages loaded fully (68/68
and 108/108 cards ready, zero error cards), with fresh screenshots inspected;
ready status is not a substitute for reference mesh comparisons.

The 05:22:08 default checkpoint completed **88/88**. The later 05:30:17
checkpoint completed **87/88**: a regression in the new wire-budget helper
incorrectly evaluated a singular edge without a 3D curve against a synthetic
origin. Reference edge range validation returns false for that edge. Skipping
that nonexistent curve restores the selected cone to **262 nodes / 464
triangles** with reference positions, normals and connectivity; 21 singular-wire
and retained-pcurve regressions pass, including an added foot-output case.

Reference unresolved-edge tracing also isolated a repeated toroidal seam's first
step difference. Its poles and transformed derivatives already agreed exactly;
the edge budget differed by two ULPs because planar circular caps disabled the
working-coordinate bounding-box path. The shape now bounds those curves after
transfer and placement with the existing reference geometric bounds circle-box implementation.
The traced budget and seam parameters then agree exactly. Three placed toroidal
assembly faces pass across mm/inch/foot and changed absolute/angular deflection;
all four focused circular-cap/working-unit compatibility tests pass. The complete
inch assembly audit drops from 24 differing faces to eight. A new default-gallery
check runs against the immutable **05:42:56** checkpoint.

For `st203-bapl`, index-by-index diagnostics were misleading: reference tracing
places source face 188 at shell traversal position 10, whereas JS retains it at
position 2. The reference diagnostic build and checked-in WASM agree on the complete
output counts and spans. The JS shell DFS already matches the reference output
prefix, but its orientation scan rejects the connected shell and restores source
order. Reference shell input/repair diagnostics are being extended to establish the
first differing edge-orientation decision. The serializer's existing topology
fingerprint ordering helpers have also been identified in this scope; replacing
them with verified general shell traversal remains outstanding. No full-suite,
complete changed-parameter, or final parity acceptance is claimed.

### Working-unit topology transfer and remaining shell traversal (2026-10-20)

The 05:42 frozen default audit completed with all 88 gallery models passing.
A fresh AP203 browser load also completed all 108 cards with zero error cards
and zero difference chips. These checks precede the shell-transfer changes below.

Reference assembly importer selects the requested assembly document unit before STEP
transfer; document unit selection passes that unit to transfer and
topology repair. JS previously passed the requested unit only to meshing, while
`buildPlanarTopology` still healed in millimetres. The topology cache now receives
the working scale. This removes the inch shell-orientation contradiction
in the large connected AP203 shell and restores the first 160 reference face visits.
The remaining traversal difference begins at a wire rebuilt by topology repair, so
reference wire-repair status and stable topology-identity diagnostics were extended
to locate its cause. Full inch parity is still pending.

Removed the serializer's B-spline bridge/cap and cylinder-pair topology
fingerprints. Serialization now retains the order established by topology
transfer; any required order must follow reference shell/wire repair. The focused
shell/orientation/shared-wire tests passed 11 tests. A fresh frozen complete
gallery audit is running after this removal; no complete acceptance is claimed.

### Shared transfer state, adjacent repair and periodic wires (2026-10-20)

The 06:05 frozen default audit completed **88/88** after removing the serializer
fingerprints. Subsequent reference wire traces showed that shell extraction also depends
on whether topology repair actually rebuilt a working wire: a no-op retains its original
stored order. Transfer now shares working-unit vertex tolerances, retained
B-spline/conical pcurve endpoints, and first/second-pass vertex repairs before
publishing planar wire order. Vertex tolerance check's `1.0000001` multiplier is
distinct from STEP edge transfer's `1.000001` enlargement.

Reference adjacent intersection traces identified the final three differing planar
wire orders. The general repair evaluates retained 2D curve intersections and 3D curve
connector deviations at the nine interior stations used by
local curve deviation calculation, enlarging shared edge/vertex tolerances
without prescribing output counts. The two circular/linear repair traces agree
numerically; the line/B-spline root still differs at floating-point scale and
requires further intersector verification. All **669** shell input face edge
identities, orientations, stored orders and resulting inch DFS visits now agree
with reference. The full inch public-model audit drops from 359 indexed differing
faces to **19**; those remaining geometry differences predate the traversal fix.

Conical projection now applies the collapsed-isoline endpoint
repair before interpolation. Reference preserves the neighboring meridian's U at
an apex and inserts a degenerate pcurve edge before wire gap repair. Direct reference
projection/singularity checks pass across placements and mm/inch, and 194 focused
conic, singular-wire, working-unit and orientation regressions passed.

The 07:00:19 checkpoint exposed a Jack shell regression in both the browser and
the full gallery. Relative classification had treated period-open B-spline and
mixed conical wires as independent contractible wires. Their repair now follows
wire validation's summed 2D curve period test and missing seam repair's cross-axis
orientation test. The fresh complete default Jack audit passes. A separate
repaired-edge issue was found during reference tolerance comparison: serializing
only the maximum endpoint tolerance incorrectly assigned it to both vertex
identities. Repairs now retain the two endpoint tolerances independently; broad
regressions and remaining geometry investigations continue.

The complete source suite and gallery are running against the 07:00:19 frozen
checkpoint, which precedes the periodic-wire and per-endpoint corrections. It
cannot establish acceptance for the later working tree. Fresh browser loads
remain part of verification; complete changed-parameter, complete suite and
final rendering parity are still outstanding.

The 07:00:19 full default audit finished **84/88**: Jack's periodic-wire
orientation regression and three faceted-solid label regressions (`clip`,
`cubsomcy`, `socks`). The latter came from counting per-face POLY_LOOP descriptor
IDs instead of the reference reader's shared vertex-pair edge identity after a metadata-only
repair publication. All four complete focused model audits now pass. Both
requested browser galleries also finish with 68/68 and 108/108 ready cards,
zero error cards and zero difference chips after the periodic correction.

Investigating the remaining inch spline frontier found mesh repair's exact
one-edge-wire rule: comparing an edge with itself returns a common vertex only
when its two vertices are the same. The planar amplification predictor had
closed an open one-edge wire in UV, introducing false intersections and
retessellating a shared spline to 415 points instead of the reference reader's 33. Replaying
the shared vertex search, including its identity and summed-tolerance spatial checks,
restores the adjacent spline face to **158 vertices / 235 triangles**, matching
the complete reference oriented graph, positions and normals under the reference
comparator. The reference reader's final checker after five amplification rounds is also being
carried through to failed planar-face output; complete inch verification remains
pending.

Removed another topology fingerprint encountered in the shared-polygon code:
the four-edge/three-circle/one-spline cap donor. Reference always tessellates the 3D curve
then visits its pcurve owners; the existing general shared planar path supplies
that polygon. All 12 cap/control/placement and changed-budget regressions pass
without the special donor rule. Shared healed endpoint tolerances now reach the
initial meshing maps as separate vertex values before amplification begins.

The next full BAPL inch audit reaches **17** differing faces after fixing the
shared open wire and preserving mesh repair's failure status. The default audit
of the 07:14:21 checkpoint finishes **85/88**, with only the three faceted-solid
label regressions whose later complete focused audits pass. Those checkpoint
results do not establish acceptance for subsequent edits.

An inch-only mixed conical wire regression exposed the order of
face repair: wire gap repair is disabled in the first wire pass,
missing seam repair joins period-open latitude wires, and only then is wire gap repair
enabled. The retained-wire replay now preserves that order rather than inserting
a collapsed edge between the original latitude endpoints. The selected original
inch face matches the reference reader's complete **421 referenced vertices / 706 triangles**,
positions, normals and oriented connectivity. Rigid-placement and working-unit
orientation checks and the complete subset mesh checks pass.

The next first divergence is in global curve distance search's B-spline distance lattice:
an interior sample within squared linear tolerance is appended before its
neighboring interval is solved. Solution insertion retains it when the later root is within
the parameter resolution. Replaying this ordering fixes the reference retained knot
parameter without changing tolerances or prescribing output counts. Polynomial
and rational synthetic oracle checks match exactly across three working scales,
both inside and outside linear tolerance. The complete BAPL inch audit drops from
**17 to 9** differing faces. The complete default Jack audit still passes.

The remaining planar mismatch also exposed two distinct issues. A STEP face can
be split into several reference faces with the same source identifier, so planar
amplification status now uses fragment identity. Separately, a completed reference
planar frontier with zero accepted triangles must stay empty: the previous
single-loop dispatcher replaced it with ear-clipped geometry. That fallback is
now suppressed only after successful reference boundary allocation; the full
shared-owner public regression includes both fragments and is being verified.
Eight focused planar frontier/amplification regressions pass.

The 07:48:21 source suite and full gallery checks are running against a frozen
checkpoint including lattice projection and fragment identity, but preceding the
latest empty-frontier dispatch correction. Fresh browser loads following the
projection correction finish with 68/68 default and 108/108 AP203 ready cards,
zero error cards and zero difference chips. Complete current-tree suite,
changed-parameter, unused-node and rendering acceptance remains outstanding.

The empty-frontier public regression now passes for the two distinct fragments
alongside the earlier shared open wire, and the next complete BAPL inch audit
has **8** differing faces. The complete 07:48:21 default gallery finishes
**88/88**; it precedes the empty-frontier and subsequent replay correction.

The distance-lattice rule also applies to extracted surface iso curves. Their
global extrema replay now preserves close lattice samples and the position used
by the global curve distance search, independently of the derivative evaluator used by roots.
Twenty-eight focused curve projection, cache-order, conical/cylindrical projection
and transfer regressions pass. On the next differing B-spline face, pcurve poles,
retained parameters, raw endpoint evaluations and UV scaling agree with reference.
The initial reference replay also agrees on all nine frontier triangles. The first
remaining divergence was an additional adjacency-based pruning pass after
constraint enforcement, which deleted two triangles retained by reference. That extra
prune is removed from the reference replay path. A direct serialized comparison now
matches the complete oriented graph, all **38 retained nodes including 23 unused
nodes**, positions and normals. Full-model and broader replay checks continue.

### Continued reference projection and revolution investigation

The full shared-owner regression passes all five selected public fragments. Its
old nearest-position matcher incorrectly merged distinct reference nodes with the
same XYZ. The helper now uses the existing oriented graph bijection and retains
its tighter normal tolerance. Synthetic duplicate-node and normal-tolerance
checks cover that distinction. Reference frontier cleanup must run after later
Delaunay vertex insertion passes as well as initial super-triangle removal; the live-state
cleanup fixes the closed-support regression without reinstating adjacency-based
triangle pruning.

The 08:12:30 checkpoint default gallery finished 87/88. The remaining Tork face
first diverged in its projected boundary coordinates, despite identical physical
edge parameters. Global curve distance search samples curve point evaluation, which uses local position evaluation
at adaptor endpoints and the polynomial cache in the interior. The earlier
lattice port used direct B-spline curve point evaluation throughout. The shared adaptor
point helper now preserves that distinction in both transfer-time projection
and extracted-iso projection. A direct current comparison of the affected face
matches all 16 nodes, all 14 oriented triangles, and normals. A new complete
current gallery remains required.

Revolution wire replay now follows reference periodic wire shift correction, including its additional
near-degeneracy test against maximum tolerance. Wire gap repair preserves newly generated
pcurves in face-oriented insertion order and propagates the reference reader's 1.001 vertex
tolerance increase. The range splitter consumes the resulting stored periodic
images without folding full-turn gaps. Export retains distinct registered UV
nodes with coincident XYZ and applies the face orientation once, including
collapsed 3D triangles. With the exact reference budget supplied only as a
diagnostic, the large inch revolution matches 236 retained nodes, all 442
oriented triangles, positions, and normals. The ordinary full inch import has
six differing faces; its budget still differs from reference.

The line-meridian projection path also needed pcurve construction's endpoint line
check before dense approximation; otherwise it lost the endpoint cache's
periodic image. All 24 existing synthetic revolution cases pass after that
correction. Additional spline-meridian tests vary curvature, scale, placement,
and working units: five combinations pass and the rotated millimetre combination
currently fails connectivity. This remains a real unresolved regression.

The bounding-box gap's controlling edge exposes a separate first divergence:
tolerance scans use a generic closest-point interval rather than the interval
retained by STEP transfer. They now reuse the reference transfer projector and
3D edge parameter adjustment normalization. Ten focused reference projection/tolerance-range tests
pass, including near-knot lattice retention across polynomial/rational curves
and three scales. The controlling edge's projected pcurve still differs from
reference at floating-point precision, so the resulting gap and budget are not yet
exact. Reference projection traces are being collected before further changes.

Fresh browser loads completed the AP203 page at 108/108 ready cards with no
error cards or count-difference chips. This does not establish graph, normal,
changed-parameter, or complete rendering parity. The older 08:12:30 consolidated
suite finished with 2595 passes, 40 failures, and 3 cancellations; it predates
several corrections above. The 08:46:32 source-only checkpoint is still running.
No complete current-tree acceptance is claimed.

### 20 October, 10:10 checkpoint

The retained-owner pcurve correction now uses the same preceding-endpoint cache
and serialized topology repair precision as reference projection. The controlling edge's
tolerance and the working-unit shape gap agree with reference; ordinary full inch
imports now match both previously differing revolution faces. The lazy owner
context preserves this order without evaluating unrelated later pcurves. Fifteen
focused projection, retained-owner, and spline-meridian tests passed after that
reorganization; complete acceptance remains outstanding.

The rotated spline-meridian case is also corrected. The last repeated range
step can overshoot the basis domain by one floating-point unit. Reference
geometry evaluation extrapolates there, whereas the generic JavaScript surface evaluator
clamped the basis. The range splitter now uses the B-spline curve adaptor and
reference revolution rotation for these evaluations. All six varied spline-basis
cases and the existing line-basis/unit cases passed (37 tests total).

The 09:33:26 frozen source passed all 88 default gallery models. This predates
the lazy owner context, final-sample extrapolation, and repeated-link correction;
it is evidence for that checkpoint only. The earlier source-only suite finished
with 2574 passes, 40 failures, and 2 cancellations. A new source-only suite is
running against the immutable 10:10:11 source checkpoint.

The first remaining inch B-spline frontier was traced through all 41 insertions.
Every oriented triangle, element ID, and triangle edge ID agrees. Of 129 live
links, only a repeated boundary link has a different direction. Reference
mesh link insertion applies each pcurve's orientation before
mesh link insertion preserves the first undirected-link registration.
JavaScript instead rewrote directions from a map of the last node-pair occurrence.
Registration now applies each occurrence's direction directly. A diagnostic
boundary replay then agrees on all 129 links and retains the reference reader's 12 triangles;
19 varied allocation/orientation tests passed. Full-import graph verification
and remaining numerical/control-node divergences are still being investigated.

### Retained pcurve sampling correction

The full repeated-link fix matches the reference reader's complete 41-node public face buffer,
including 25 unused nodes, all 12 oriented triangles, positions (maximum distance
1.8e-14 inch), and normals (2.3e-16). Four face differences remained in that full
inch import.

A separate divergence occurred after a correct degree-one pcurve had already
been stored. The shared-polygon override path inferred an iso line from endpoint
parameters obtained by a different inverse projection. On a shallow support this
shortened the classifier's U range by about 2.2e-7 and moved all nine grid nodes.
2D edge sampling instead evaluates its retained pcurve adaptor at
edge parameter evaluator's polygon parameter. The sampling path now does exactly
that. The former degree/source-kind/near-iso reconstruction and its fitted
thresholds were removed (roughly 470 lines).

Five new reference-adaptor tests cover polynomial/rational pcurves, transposed
supports, and absent retained evaluations. They pass on the correction; running
those tests against the previous inference fails. Twenty-four additional stored
pcurve, projection, and varied analytic-trim tests pass. A complete current inch
import now has three differing faces: two with small position deviations around
one shared boundary, and one with control-node/connectivity differences. Neither
comparison tolerances nor existing acceptance expectations were loosened.

Both requested browser pages completed fresh loads after the repeated-link
change: 68/68 default cards and 108/108 AP203 cards, with no errors or count
mismatch indicators. Screenshots were inspected. These page loads predate the
retained-pcurve simplification and do not establish all-parameter acceptance.
The 10:10:11 source suite and whole-gallery audit likewise test their explicitly
frozen earlier checkpoint; later changes require their own final verification.

### Ordered owner projection

Reference projection diagnostics identify the next divergence before tessellation:
the first B-spline face shortens a shared edge correctly, then the next face
projects that updated interval. The old JavaScript preparation generated every
component pcurve before any face repair, so the later owner retained an obsolete
projection domain and cut the shared endpoint again. The reference reader's full shape-healing
trace and topology repair/wire repair call order confirm sequential face visits.
The shared-wire preparation now generates each owner's pcurves immediately before
repairing it; earlier owners retain their original stored curves and singularity
edges. The final shared parameterization pass remains after face repairs.

Four new minimal two-face reference-oracle cases vary millimetres/inches and a
permuted/translated placement. They verify both final shared ranges and retained
projection domains and pass. The previous preparation order fails the two inch
cases. Seventeen existing shared-wire, orientation, and retained-pcurve tests
also pass. The newly written test initially assumed a range cut also occurred in
millimetres; reference showed no cut in those variants, so its retention check now
compares against the original transfer interval independently of whether a cut
occurs. No established acceptance assertion was changed.

The 10:10:11 frozen source completed the default whole-gallery audit with 88/88
models passing. A new gallery audit runs against the 10:36:22 immutable checkpoint
including both the pcurve simplification and ordered owner preparation. The older
source-only suite is still running. Current all-parameter acceptance is pending.

The full inch import after ordered owner preparation now has one differing face,
with 156/158 referenced nodes and 229/232 triangles. Both earlier shared-boundary
faces now match reference. The complete primary-mesh buffers have identical unused
node counts (305 each); the remaining total-node and triangle differences are
confined to that control/refinement face. Its first divergence is next to trace.

### Retained-pcurve tessellation phase

The remaining inch frontier lacked one parameter from the reference reader's
segment subdivision. Reference tests the healed pcurve's UV branch;
JavaScript had tested its earlier projection branch and subsequently reused the
shared polygon. The retained-pcurve stage now exposes both direct 2D curve evaluation and
adaptor evaluation, visits the healed owner representations, and refines retained
parameterized polygons before sampling UVs. The replay cache is scoped to the
owner-map revision. No target counts, node padding, or model conditions are used.

Four reference edge-parameter cases vary working units and transformed placement
with another absolute deflection/angular budget. All pass; the two inch cases
fail against the prior tessellation phase. Ten ordered-owner/shared-wire/retained
pcurve tests and fifteen further stored-pcurve, multiwire, and varied trim tests
also pass. The temporary ESP_12 regression from deleting iso inference is fixed:
all 41 complete public meshes now pass the reference comparison.

The complete original-context BAPL inch import now passes compareReferenceResults,
including all 44 meshes, hierarchy, 13,952 retained nodes, 305 unused nodes, and
16,122 oriented triangles. Maximum position distance is 2.2e-13 inch; maximum
normal distance is 9.3e-8 with the unchanged reference audit tolerances. The report is
`/tmp/root-bapl-healed-pcurve-tessellation-inch-complete-comparison.json`.

The 10:50:01 immutable checkpoint starts fresh default and inch audits of all 88
gallery models and the consolidated npm test suite. Earlier checkpoints remain
separate evidence. Minimal two-face public-mesh probes still expose pre-existing
broader differences (including a reference/source three-node difference in inch
output); they are not claimed as whole-mesh acceptance by the focused domain
or edge-parameter tests. The older 10:10:11 source-only suite is still running.

### Retained per-edge UV bounds and working-surface evaluation scope

Minimal two-face public imports first diverged at the relative deflection budget:
JavaScript used 0.1209438111340002 mm, while reference used 0.12076247718516743 mm.
UV bounding box expansion bounds each healed pcurve separately and clips a
nonperiodic edge interval only when it strictly straddles a natural bound. A
whole interval extending beyond that bound remains outside. The endpoint-only
shared-wire transfer now runs on private topology copies for bounds queries,
retaining reference owner order without mutating the meshing transfer state.

Surface bounding box expansion uses parameter tolerance conversion(linear tolerance), or
1e-9, to select the pole hull versus the continuation grid. Its grid evaluates
scaled working-unit poles before occurrence placement. Reference retained pcurve
rectangles and raw grid extrema agree with the new bounds path; the four public
two-face cases now pass complete position, normal, connectivity, and unused-node
comparison in millimetres/inches and transformed placement. Eight combined
ordered-owner/shared-edge reference regressions pass after working-unit arithmetic
was applied to closed-surface continuation probes.

The 10:50:01 default gallery completed 88/88. Its inch sweep found a differing
jack_in_the_box mesh and remains incomplete; investigation is pending. The newer
11:19:57 bounds checkpoint has a separate running default gallery audit. The
10:10:11 source suite and 11:19:57 source suite were stopped as superseded,
without claiming completion. Their exact process stop records are in /tmp.

A V8 profile of the slow ESP_12 inch preparation located repeated reference-extrema
surface grid construction. The surface search retains that grid after
initialization. The source now keeps an evaluator for the converted working surface
throughout one projected curve walk. Twenty-four evaluator tests pass, including
two lifecycle regressions that fail with the earlier scope. Thirteen reference
projection/ordered-owner/shared-edge regressions also pass. A complete inch mesh
comparison is still pending, so no performance or broad parity claim follows
from the profile alone. The 11:24:42 immutable checkpoint starts the replacement
source suite including this change.

### Cone apex repair before the second wire pass

The frozen 10:50:01 inch gallery has completed at 85/88; its remaining failing
models must still be investigated. The complete ESP_12 inch output passes after
scoping the converted B-spline projection evaluator. Profiling also identified
the same repeated grid lifecycle in analytic-on-B-spline projection. Both paths
now retain their working surface evaluator throughout line fitting and approximation.
Twenty-six evaluator tests and six analytic reference regressions pass. The scoped
inch import passes all complete buffers; observed wall times under concurrent
validation fell from 798.68 s to 461.59 s (B-spline scope) and 367.93 s (both
scopes). These are concurrent-run observations, not a controlled benchmark.

The complete BAPL inch output also passes all 44 meshes after the retained UV
bounds changes, including unused nodes; see
`/tmp/root-bapl-reference-bounds-working-scope-inch-complete.json`.

In the jack cone, the first divergence was an artificial 2.985045541589694 mm
vertex tolerance introduced by closing a period-open rim with wire gap repair before
its seam existed. Periodic degeneracy repair runs before
missing seam repair: periodic conical loop test checks the absolute sum of endpoint U spans,
their full-period extent, and an apex strictly outside the wire's V range. It
adds the apex wire and orients the rim around the enclosed material. The source
orientation stage now replays those structural tests and retains that seam
incidence for the second wire pass. No model identity or topology fingerprint is
involved.

Both affected cone faces now match the reference public buffers in the original
full inch import. A minimal singular cone passes complete mesh comparisons in
millimetres, inches, and feet, with original and transformed placement; the
previous source fails the new regression. The existing periodic conical tests
also pass. Eight other faces in the full inch import remain different and are
being traced independently. Default-gallery and full-suite checkpoint results
remain distinct from these later source changes.

The 11:19:57 bounds checkpoint completed the default gallery at 88/88. The later
working-evaluator and cone-apex changes pass 37 combined evaluator, complete
public-mesh, and edge-parameter regressions. Full-suite runs remain checkpointed
and incomplete; no full-suite pass is claimed.

For the remaining jack B-spline face, the frontier, pre-control graph and first
six control rounds match reference. Round seven proposes the same 142 candidates,
but reference skips candidate UV [0.5482822093325687, 0.020219109548610784] because no
triangle contains it; source inserts the adjacent rounded V value. The earlier
boundary tessellation already differs at its first curve parameter (reference
0.03798132395833119 versus source 0.03798132395833122). A standalone source walk
with reference placement and reference budget reproduces the reference parameter exactly.
The relative working-unit budget and its placed support box are therefore being
compared before changing candidate insertion or normal rules. No production
refinement change has been made from this observation.

### Spherical missing-seam support bounds

The B-spline control-round discrepancy originated in the free-shape budget, not
the insertion predicate. A mixed body containing a spherical cap fell back to
source-coordinate support bounds because resolveReferenceSphericalFacePcurveRange
rejected its period-open trim. The resulting working deflection was
0.00020487086306186284 inch rather than the reference reader's 0.00020487086306186255 inch.
A direct source curve walk with the reference budget and placement already produced
the exact reference boundary parameters.

Missing seam repair supplies a spherical pole edge at ismodeu*pi/2 and
two meridians for one U-period-open wire. The bounds path now includes those
retained edges and derives the pole sign from the oriented wire, preserving the
raw projected pcurve hull. This makes the working support box available and
recovers the exact original shape budget. The complete B-spline public mesh now
passes reference comparison, including every node and triangle. Seven other faces
in the full jack inch import remain different.

Four new reference cases compare the healed UV rectangle and complete meshes of a
minimal cap/B-spline/plane body in millimetres/inches and original/transformed
placement. All pass, as do six existing stored-sphere and working-bounds tests.
The untransformed minimal-body budgets are bit-equal; the transformed budgets
still differ by about two ULPs despite equal complete public meshes. This numeric
residual remains open and is not hidden by changing an existing expectation.
The 11:51:58 gallery audits predate this last spherical-bounds extension.

### Generated spherical meridian pcurve refinement

The next original-context sphere frontier was missing one parameter on each
meridian branch. The reference reader's initial 3D approximation walk has ten points, then
pcurve deflection refinement adds the midpoint of the interval around
0.8767248774..1.0287805547. The measured source-unit square surface deflection
is 0.000040341529918517, above the unchanged 0.00004034145046576043 edge limit.
The stored meridian pcurves therefore refine the physical edge after curve sampling.

The common meridian sampler now visits each retained constant-U branch in reference
working geometry, preserving the initial node-count snapshot between owners.
This also fixes the two other spherical faces in the original full jack inch
import. Only its two torus faces and two linear-extrusion faces remain different.
Six new complete-public-mesh cases vary millimetres/inches/feet and transformed
placement at an explicit physical deflection budget. All pass; the previous
phase fails the four inch/foot variants. Eleven existing sphere/meridian/bounds
regressions pass. No established count or geometry assertion was relaxed.

The long 10:50:01 consolidated suite has reported geometry failures and many
subprocess timeouts, and remains incomplete. They require fresh investigation;
its gallery passes do not override those results. Later live source changes are
not retroactively included in that frozen suite.

### Copied torus seam interval

The first remaining torus divergence occurs after an identical frontier graph and
UV metric. Surface-node insertion 65 sees a different V coordinate because the
generated meridian's tangential-deflection parameters already differ. Reference
healing traces isolate the earlier operation: shell assembly creates the seam
with upper parameter 0.47184716415701378, then wire assignment to surface patches copies it through
edge copy with replacement vertices and edge range copy before pcurve reassignment.
Edge range copy evaluates `first + beta * (last - first)` even at beta=1, producing
0.47184716415701383. The inner-wire configuration skipped that edge copy.

The configuration now uses the existing general replacement-range helper. The
reference seam's five C1 poles become bit-equal, and face 6679 passes the complete
original-context jack inch public-buffer comparison. Face 6844 and the two
extrusion faces still differ. Fifteen neighboring torus projection, C1 and
working-coordinate regressions pass. No reference algorithm change was needed;
the existing opt-in healing diagnostics supplied the before/after intervals.

The 12:08:46 frozen default audit completed 88/88 models. Its inch audit and
source-only suite are separate checkpoints and do not contain this range fix.
The 10:50:01 consolidated run completed with 2628 passes, 43 failures and two
cancellations (2689 total reported tests); those failures remain open, including
both geometry assertions and subprocess timeouts. Gallery passes do not establish
a passing test suite.

### Mixed analytic supports in working coordinates

The second torus has an identical degree-six seam curve, frontier and range
metric. Its first different insertion is 208, after boundary node 51 differs in
V. Replaying the seam walk with the reference reader's 0.00042495763306132044 inch deflection
reproduces every retained parameter exactly; source had 0.00042495763306132010.
The shape's support box fell back to document coordinates because working bounds
did not support cones or planar mixtures of lines, ellipses and B-splines.

The working support path now transfers those curve adaptors before placement and
uses the reference restricted cone support calculation. The existing circle bounds
share their interval traversal with the radius-weighted ellipse extrema from
analytic bounding box expansion(ellipse), preserving the circle's original arithmetic. Line endpoint
evaluation can return working coordinates directly without dividing by the
source length factor and multiplying again. No shape selectors or numerical
adjustment constants were added.

The full original jack inch import now passes 54/56 complete meshes; both torus
faces pass including every retained node, normal and oriented triangle. Its two
extrusions remain different. A six-face mixed support scope has exact reference
budgets in millimetres, inches and feet under original and permuted/translated
coordinates. Per-face boxes also agree with reference within 1e-11. Four complete
millimetre/inch public-mesh variants pass. The two foot variants still have an
unresolved mesh difference despite exact budgets; this is tracked separately
and no whole-unit parity is claimed. Six copied-seam cases and nineteen existing
working/cone/line controls pass. The previous source fails one copied-seam
interval test and three of the six mixed-support budget comparisons.

Frozen source 12:43:41 contains the completed torus and working-support changes
(manifest ff5e9bcd2c693ec395ae7b98151956f4878581d329988c55dae3afb21d74718c).
Both default/inch gallery audits and npm run test:src are running against it.
The prior 12:08:46 inch audit completed 85/88, with jack, ph4m3 and rear still
different. Its source suite is still running and remains a separate checkpoint.

### Retained extrusion pcurves and spherical support bounds

The cone support path must also retain the singular vertex-loop edge. Reference
surface analysis places its full-U pcurve at `-reference radius/sin(cone half-angle)`;
omitting it collapses the range and changes downstream shared-circle healing.
The two affected compatibility groups now pass all 24 reference comparisons. The
combined working-support/cone controls pass 37 tests.

The remaining placed extrusion budget required two reference contracts: the 33x33
surface bounds working-coordinate grid, and sphere bounds calculation's Cartesian
extrema plus boundary circles. Spherical UV bounds now include retained B-spline
pcurve poles. The original placed extrusion body has the exact reference inch budget
and complete public mesh. Twelve new/extended extrusion/sphere checks pass.

For the final periodic extrusion, reference 3D edge parameter adjustment/analytic point-to-curve distance extrema supplies
the analytic edge intervals. The old one-closed-rail path averaged V and projected
XYZ again; it has been removed. Both wires now use the existing retained-pcurve
and shared-owner seam lifecycle. The full original inch import passes all 56
meshes, including positions, normals, oriented connectivity and retained unused
nodes. Its selected extrusion metric is bit-equal and all six refinement stages
match the reference graphs. This result does not establish parity for every unit or
model: the default and foot variants still differ during control insertion.

Code-owned notched circle and ellipse extrusions exposed a second range bug when
the seam rotated away from zero. Reference bounds the healed pcurve intervals, not
the support's natural 0..2pi domain. Bounds now use retained line evaluation and
the restricted 2D B-spline pole hull before the surface grid. All
eight synthetic circle/ellipse, zero/rotated-seam, mm/inch complete comparisons
pass. The rotated ellipse's exact budget, frontier and all eleven control-stage
graphs match reference. Fourteen focused range/extrusion/budget tests pass.

Reference diagnostics now expose the local extrusion and stored ellipse frames.
The separately linked diagnostic artifact at
`/private/tmp/comparison-reference-local-extrusion-20261020-130530/` was checked against
checked-in dist for all 56 original public meshes in default and inch units,
including exact float-packed positions/normals and indices. No geometry kernel algorithm was
changed. Its JS SHA256 is
`f40c698891c90ee23ecb6d071d5494f0700deffc8c77dbf3695e7b73e3baf519`;
WASM SHA256 is
`613b4f4b70458d7c80b6b24ec21dfcb70076df57e566bae2a60b848536addc80`.

The 12:43:41 gallery checkpoint completed 88/88 default and 85/88 inch. Both
superseded source suites were stopped after recording their exact process families
in `/tmp/root-superseded-source-suites-stop.json`; neither is a passing complete
suite. The earlier checkpoint also reported rear, conical-half-band, high-aspect
torus, compact-cone and boundary-iso replay failures. These remain open until
verified against the latest source and reference oracle.

### Composed-wire endpoint cache and mesh repair ownership

Reference projection-point diagnostics identify the default-unit continuation:
line fitting continues the final analytic trim from the preceding ellipse's cached UV.
The independently projected chord loses a slope of approximately -5.65e-16.
Extrusion owners now participate in the existing predecessor cache, including
lazy preparation of analytic and B-spline predecessors. Surface matching also
compares the actual extrusion vector and basis data instead of treating absent
B-spline fields as an extrusion identity.

The composed rail/seam wire must then pass through the existing reference
nearest-endpoint connection pass before registering nodes. Its sequential endpoint
copies determine the shared representatives. Mesh initialization registers
both pcurves of the generated seam before the companion trim; the sampler now
preserves that order. Node insertion setup feeds every oriented edge
except its terminal point to point insertion, before merged-node allocation, so range
samples are retained independently of the final node pool.

The complete original body now passes default, inch-ratio and inch-absolute
comparisons; the default regression previously failed in the second refinement
pass. Fifteen extrusion/range/working-budget controls pass, including the eight
synthetic notched conics. Full original imports pass all 56 public meshes in
inches and every default face. The foot body difference belongs to a neighboring
extrusion (11095); the original target's frontier and all control graphs pass in
feet as well. This neighboring extrusion has a first differing insertion in the
third control pass and remains open.

The separately linked reference diagnostic module also matches checked-in dist for
all 56 meshes in feet after normalizing both outputs to their exact Float32
render buffers, with matching indices, normals and hierarchy. Comparing its
Float32 output directly to baseline doubles is not a valid node-key comparison;
that initial diagnostic was corrected without changing production tolerances.

The consolidated test is running on frozen 13:26:42 source (manifest
c55b7feedb26d993293dbf96d05260ff5c24647e9ae51b9354aead252bfec015).
It predates these last cache/mesh repair refinements and is not final acceptance.
The refreshed browser default gallery has 68/68 ready and no errors or diff chips;
AP203 has 108/108 ready and no errors. These aggregate chips do not replace the
strict complete-buffer audits or validate every parameter setting.

### Stored conic endpoint transfer on B-spline owners

The inch comparison of ph4m3-st first differs before NURBS seeding: reference retains
supplied degree-one pcurves, whereas source replaces the conic trims by newly
projected endpoints. Reference mesh repair snapshots show the incoming retained
endpoints; projection-point logging confirms there is no generated pcurve on
those B-spline owners. The source STEP pcurves were present and parsed correctly.

resolveMatchingDomainPcurveDomain transferred the B-spline surface and B-spline
3D poles, but left circle/ellipse origins and radii in source units. Thus
edge projection's lifted endpoint projection compared different coordinate
systems. Analytic lengths and line vectors now transfer before curve evaluation,
with dimensionless conic/B-spline parameters preserved. Reference Init2d explicitly
evaluates the 3D curve at both retained endpoints on the transferred geometry.

The complete ph4m3-st import now passes default, inch, foot and inch-absolute
comparisons, including retained nodes, normals and connectivity. The source
before this correction failed faces 4240, 4690 and 7780 in inches. A complete
multi-parameter regression was added; neighboring supplied-pcurve/representation
checks are running. Fourteen cache controls and the new working-UV cache-copy
regression pass. Cache copies preserve retained working UV provenance instead of
performing another document-unit round trip.

For periodic extrusions, line intersection parameters averages the two
periodically coincident junction representatives when both lie on the cut. That
reference rule now determines generated seam V endpoints before mesh repair. It
makes the neighboring foot extrusion's range metric bit-equal as well; its third
control pass still differs and remains open.

Full original jack public-buffer comparisons pass all 56 meshes in both default
and inch units. The new frozen 14:02:55 checkpoint contains these changes
(manifest 08cf53b87c890699fe7d1f2bf1bd784fb7cd390cc560d656fe7beff337b7a69a).
Complete default/inch 88-model audits and a focused rear inch audit are running
against it. The consolidated 13:26:42 run remains separate and predates the latest
fixes; no complete suite pass or all-parameter gallery acceptance is claimed.

### Transferred extrusion direction during B-spline projection

The neighboring foot extrusion's remaining first divergence was in its generated
B-spline pcurve. The mesher used the correctly transferred extrusion vector, but
the pcurve walk scaled only the basis and reused the document vector. Reference
local-extrusion diagnostics verify every support-frame/radius component; the
transferred direction differs from its source representative by one ULP after
unit direction / unit direction construction. The pcurve walk now uses the same
buildReferenceWorkingLinearExtrusion path as analytic projection and meshing.

The complete twelve-face body now passes default, inch, foot and inch-absolute
comparisons. Six projection/frontier/body regressions pass. Other foot bodies in
the complete jack import still differ; this body result is not whole-file foot
acceptance. Six code-owned circle/ellipse lifted-pcurve range controls also pass
reference comparisons across mm/inch/foot, and eight complete stored-pcurve and
representation regressions pass.

The focused rear inch audit completed with mismatches in three of forty meshes:
LRHUB_SPINDLE, LRHUB_LOCKWASHER and COVER2. Their selected reference/source traces are
being collected before changing their torus/cone algorithms. No model-specific
production handling was introduced.

### Toroidal endpoint-chord projection before cubic interpolation

The complete frozen default-unit audit at 14:02:55 finished with **88/88 models passing**. Its inch audit still reports `rear`; this snapshot predates the torus correction below and the extrusion-direction correction above.

For `rear` face 806840, the first divergence was the retained B-spline pcurve degree. Reference stores a degree-one chord for edges 284140 and 284200; JS unconditionally interpolated cubic torus pcurves. Projected line construction first repairs four endpoint/probe UVs and tests the source lattice's distance to the surface normal line, using transfer precision rather than mesh deflection. Only a rejected chord reaches interpolation. The torus projector now runs this existing reference-derived geometric validator before interpolation. No counts, model identifiers, or fitted thresholds select the result.

The original full-shape reference trace and the corrected live owner replay for face 806840 have exactly equal allocated boundary UVs, interior candidates, and triangle indices. Four new minimal public-face extraction tests compare all reference retained pcurve coefficients in inch and millimeter output, including a neighboring trim that must remain cubic: **4 passed**. The frozen previous implementation fails all four. Existing torus context and working-unit controls: **9 passed**. Whole-file `rear` output and the separate revolution-derived cone discrepancy remain under investigation; this is not complete parity evidence.

### Line-generated revolution wire orientation before endpoint healing

The full reference mesh repair trace for `rear` face 757640 starts with the spline trim, then the lower circular rail, the second spline, and the upper rail. JS previously healed the same wire starting at the upper rail. The pcurve coefficients and edge parameters already matched; the different sequential visit order selected different endpoint UV owners, moved the range bounds, and inserted five unintended surface nodes. A minimal public-face extraction reproduces the original full-shape reference healing stages exactly.

Line-generated revolutions now use the same topology repair face orientation, pcurve wire ordering, mesh repair, and shared UV allocator as circular and spline-generated revolutions. Their V tolerance follows 3D curve evaluator's linear resolution rather than the circular angular fallback. Four minimal mirrored-trim output comparisons in inch/millimeter pass; the previous frozen implementation fails the two inch cases. The varied revolution controls pass **56 tests** across split rails, taper, scale, analytic/spline meridians, placements, output units, and deflection choices.

The complete original `rear.stp` inch output now passes `compareReferenceResults` for **all 40 meshes**, including hierarchy, metadata, retained/unused nodes, positions, normals, and connectivity (`/tmp/root-rear-inch-reference-wire-order-complete-comparison.json`). Fresh default/inch gallery audits and an AP203 foot audit use the 14:29:58 frozen source manifest `702d3b5991f66ae4a7ad7c41cdcf8ffa3caacfc0d4e6dc79620db0a52e8f42ab`; they remain in progress.

Both requested browser galleries finished their current configuration: default **68/68 ready**, AP203 **108/108 ready**, zero errors and zero difference badges. This does not replace the pending output-unit audits or full test-suite acceptance. The earlier 14:02:55 inch audit finished 87/88 (only `rear`), before the torus/revolution fixes.

### Generated spherical seam tolerances and adjacent face control

The foot-unit first divergence on `jack_in_the_box` face 1956 occurs after equal boundary allocation, range metrics and initial surface nodes. Reference raises shared vertex 1966 to `1e-5` working units when topology repair constructs the adjacent spherical pole-opening meridian. 3D edge curve reconstruction explicitly uses `max(1e-5, edge tolerance)`; vertex tolerance correction propagates that bound. Mesh deflection then uses twice the maximum face/edge/vertex tolerance. JS retained only the original circle-on-spline deviation, which selected a smaller refinement threshold.

`updateMissingSeamVertexTolerances` now handles circular and spline spherical trims whose oriented pcurve endpoint deltas satisfy the reference wire validation full-period condition. Existing vertices are raised only when they lie at the selected meridian; a vertex away from that cut keeps its original tolerance. The generated face itself also sees the constructed meridian tolerance. Reference working-unit factors are retained when converting these topology tolerances back to source units.

Twelve code-owned latitude-cap cases compare reference incident-vertex and face tolerances across millimeter/inch/foot output, cyclic frame rotations, and original vertices on or away from the cut: **12 passed**, versus **12 failures** before the fix. Existing tolerance/spherical-pole controls: **11 passed**; spline/projection/notched-extrusion controls: **25 passed**. Complete adjacent spline/extrusion bodies in default/inch/foot: passed. Two closed extrusion walls additionally needed the ordinary reference face-deflection threshold after shared-edge sampling; their edge discretization still uses its own budget. Foot complete-body comparisons for reference meshes 9, 24 and 34 pass. Small normal accumulation differences remain within the comparator's normal tolerance; these results are not a claim of bit-identical double arrays.

### Generated torus seam curve-on-surface refinement

For foot face 6679, reference and JS already have exactly equal generated 3D seam B-spline poles/knots and initial curve sampling parameters. The first divergence is pcurve deflection refinement: reference adds the midpoint of an interval whose analytic surface curve exceeds the chord-deflection threshold, even though its approximated 3D seam did not require subdivision. The torus inner-wire seam now applies the shared reference-derived surface-UV midpoint checker to both pcurve occurrences in local working coordinates, preserving the original interval-prefix length across the two passes.

The corrected full owner replay has exactly equal reference frontier UVs and accepted interior candidate UVs. The complete original `jack_in_the_box.stp` foot output now has zero face differences; whole-output comparison is recorded separately in `/tmp/root-jack-foot-complete-generated-seam-fixes-complete-comparison.json`. New complete-body default/inch/foot regression coverage is running. The earlier frozen AP203 foot audit finished **47/54** before these seam fixes; its failures were jack_in_the_box, nasty_cheese, rear, socks, st203-bapl, tork and vaccase_asm_solid. Fresh verification is still required, alongside the ongoing consolidated test suite and latest galleries.

### Retained cylinder frontiers and natural surface budgets

The reference cylinder commit binds every registered boundary node before writing live triangles. A foot-unit cylindrical face retained six nodes while its sole triangle used only three; JS serialization discarded the unused boundary nodes. The common cylinder frontier now carries its registered boundary count into serialization. Whole `nasty_cheese` output passes, and a complete-file default/inch/foot regression passes.

Standalone finite extrusion faces have natural parameter bounds without explicit boundary wires. Reference shape bounding box calculation samples those bounds in working coordinates. The working-box resolver now uses those finite domains, and planar POLY_LOOP lines share the transferred endpoint adaptor instead of invalidating the entire working box. A valid working box also survives an empty source-space box. Geometric-set refinement converts its authoritative working budget back into source-distance units without overwriting explicit caller overrides. Thirty-two code-owned extrusion comparisons pass across spline/line/circle/ellipse bases, source units, output units, and relative/absolute deflection.

### Reference triangle degeneracy before refinement

The `socks` foot spline had equal reference/JS UV node sets and triangle graphs through nine passes. Reference skipped two incident triangles before examining their links in pass ten; JS accepted an angular midpoint. Triangle geometry calculation rejects any squared working-space link length below `1e-12`, UV cross-product magnitude at most `1e-9`, or a normal below smallest positive normal double. JS now applies these reference gates before processing links and uses consecutive link vectors for its normal. The unused fitted deflection-limit multiplier was removed. The complete original `socks` foot output passes, including unused nodes and connectivity; a complete-file regression across three output units passes.

The 13:26:42 frozen consolidated suite finished with 2,689 passes, 27 failures and two cancellations out of 2,734 tests. Several failures predate the later corrections; they remain verification work until rerun against current code and the reference oracle. The 14:48:57 frozen source suite remains in progress. Fresh default/inch complete-gallery audits use the 15:23:10 source manifest `77e951ac0d8bb762b1bf633cb013cf7b6885a401e4e03d9784bc2c234ec8f6cc`. Foot discrepancies in other assemblies are still under investigation; no complete parity claim is made.

Reference diagnostics now keep topology identities independent of whether healing logs are enabled and filter control decisions by explicitly requested iterations. Six focused diagnostic tests pass against the immutable 15:11:44 artifact. Additional caller-selected pcurve samples are being added to inspect actual tessellation parameters without modifying curve data or reference mesh behavior.

### Planar polygon pivots and spherical projection order

The `vaccase` foot planar frontier has exactly equal stored reference/JS pcurves at its tessellation parameters and exactly equal initial Watson insertion graphs. Its first divergence is polygon decomposition: JS used hypot/atan2, while constrained Delaunay triangulation uses 2D vector magnitude and its asin/acos angle branches. The shared decomposition now follows those operations, using the existing Emscripten inverse-trigonometry implementation. An added reference vector-angle diagnostic confirms all 1,028 generated quadrant/scale comparisons exactly; the host inverse-trigonometric functions differed on six. Fourteen varied planar regressions pass, and complete `vaccase` default/inch/foot output passes. An unused uniform interior-node quota helper and its two unused imports were removed rather than retained as a count-fitting facility.

Caller-selected topology pcurve parameters pass seven focused diagnostic tests. The immutable 15:27:28 artifact preserves the baseline public hierarchy, face metadata, float32 position/normal buffers, and exact indices for both jack_in_the_box and vaccase in default/inch/foot. Extended diagnostic metadata is excluded when checking this shared baseline contract. The later 15:39:13 artifact adds only the opt-in planar-vector-angle diagnostic.

For `rear` circular spherical trims, the first projection divergence is pcurve construction's endpoint cache. Reference generates pcurves in translated wire order; JS generated them in source order and reversed only the later classifier. Reference traces and a minimal extracted public face reproduce the different line fitting decisions. Circular spherical pcurve generation now follows the translated traversal before restoring source edge indexing. The complete affected UPPER_CONTROL_ARM occurrence passes (3,544 retained nodes, 4,026 triangles), and six minimal comparisons across rigid placements and output units pass. Other mixed spherical trims and the remaining assemblies still need investigation.

The frozen 15:23:10 default gallery audit completed **88/88**; its inch audit remains in progress. The frozen 15:30:49 AP203 foot audit completed **51/54**, with rear, st203-bapl and tork still failing. This snapshot precedes the spherical projection-order correction. A fresh consolidated `npm test` run uses that same 15:30:49 source snapshot and the immutable 15:27:28 reference module; it is still running. These partial checks do not establish complete parameter or bitwise parity.

### Auxiliary working geometry, invalid ranges, and retained closed-spline intervals

The 15:23:10 inch gallery finished **88/88**. The frozen 16:04:04 AP203 foot audit finished **52/54**, with only rear and st203-bapl still differing. Tork now passes completely. The default and inch audits of that snapshot remain in progress. Both browser galleries were reloaded at approximately 16:22 with the newer source; completion is pending.

Tork's first discretization divergence was its root auxiliary-geometry box. JS disabled working bounds whenever auxiliary representations existed, and bounded finite lines/circles and B-splines with different operations. Auxiliary bounds now run after unit transfer and placement, using reference conic extrema and the geometric spline span and sag calculation. All six root bounds and the deflection budget match the original reference trace exactly; all 30 parameters of the inspected spline then match exactly. Traversal continues over supported siblings when another auxiliary item is unsupported. Related nonrenderable representations retain reference assembly children even with one renderable mesh. Fifteen code-owned comparisons across five auxiliary curve families and three units, plus existing hierarchy/bounds controls, pass (27 tests).

The last tork face has a valid-looking UV width but a working range length below 1e-9. Parameter range adjustment rejects it before node allocation. JS now uses this working-length gate and preserves the resulting empty face instead of filling it through a fallback. Twelve controls vary U/V range, parameter width, and geometric scale. The complete affected tork body passes with 3,591 nodes and 4,064 triangles.

For st203-bapl, reference emits one planar face in foot units where JS emitted two. The first divergence was planar containment reprojecting vertices instead of respecting transferred spline intervals. A second divergence was discarding already-increasing intervals on closed supporting splines, allowing later sampling and bounds to choose the other geometric branch. Closed-spline transfer now retains these intervals, and curve bounds consume them. The minimal two-wire face then matches the reference reader's budget, 151 vertices, 151 triangles, and zero unused vertices. Full output comparisons pass for two rigid placements in millimeter/inch/foot. Twenty-four additional closed-transfer, amplification, and auxiliary-budget controls pass. The original complete assembly still has a shell face-order difference under investigation; this is not whole-file parity evidence.

### Mixed spherical caches and geometric iso closure

The frozen 16:04:04 default and inch audits both completed **88/88**. The browser reload at approximately 16:22 completed default **68/68** and AP203 **108/108**, with no errors or difference badges. These browser results precede the following changes and cover the page's current settings only.

For rear's mixed spherical trims, the spline tessellation parameters already matched reference. The first divergent boundary was the circle pcurve: the reference reader's preceding B-spline projection populated pcurve construction's endpoint cache, while JS kept that cache only between circles and projected in source order. Mixed trims now generate pcurves in translated wire order and retain projected spline endpoints before wire healing. Spherical B-spline approximation also retains isocurve detection endpoint corrections and normalizes both spherical periods before interpolation, using the same reference-derived operations as circular projections. Six full minimal-output comparisons across two placements and three units pass; 63 varied spherical controls pass. The complete affected rear body now passes with 2,976 retained nodes and 3,736 triangles. The whole rear foot audit is down to seven differing faces in three other bodies.

For st203-bapl, the reference reader's shell repair reports no changed orientations, while JS previously reversed eleven B-spline faces and published DFS face order. The earliest retained-iso difference used STEP uClosed/uPeriodic flags to choose an endpoint representative. The pcurve fit tests U and V closure on the transferred geometry at the working projection tolerance. The shared boundary-iso reconstruction now performs that geometric closure test. The original shell order and all reference face orientations are restored; differences in the full original foot assembly drop from 675 index-aligned face differences to 18 actual differences, all in its primary body. A new three-face topology regression passes across two placements and all three units; seven reference geometric-closure/curve-projection controls pass. Remaining UV ownership, refinement, normals and connectivity differences are still under investigation.

The 14:48:57 frozen source suite completed with 2,694 passes, 26 failures and zero cancellations out of 2,736 tests, before these fixes. The 15:30:49 consolidated run is still in progress. A fresh required src suite and complete default/inch audits now use the 16:37:15 source manifest `5eab8b221e2b037d7fe972cbe47df1950a43baa064e7de840f5015703c572197` and immutable reference diagnostics from 15:39:13 where required. These checks are pending; no complete-parity claim is made.

### Circular torus projection and working-unit periodic conversion

Rear face 66530 fell through to a boundary-only mesh because its circular projector supported accepted straight chords only. Reference rejects the chord on one circular trim and continues to an uniform projected cubic. The shared toroidal projection factory now accepts circular sources as well as B-splines, preserving transfer-before-evaluation and interpolation. All 33 reference topology pcurve samples match exactly on each of that face's four edges, including its cubic trim. Six extracted-output comparisons and eight varied torus controls pass. The complete rear foot audit is down to six differing faces in two bodies. Diagnostic mesh-job tags now establish their actual source identities: 341190, 341550, 347210, 565490, 565810, and 573710. A job's traversal index or face-count match alone was insufficient to identify repeated assembly names.

A new opt-in TraceStepTopology `traceSurfaceGeometry` descriptor exposes reference B-spline control nets, knots, multiplicities, periodic/closed flags and rational weights without modifying mesh behavior. Five diagnostic/request-isolation tests pass against the immutable 16:51:37 artifact (WASM SHA-256 `e84ef84c06b561ef19a43cf14b0530b658e5a791beb7077fe4a2c5a0c8a7d8e5`). Reference showed 97 U poles and periodic degree-five endpoint multiplicities for st203-bapl's foot support; JS kept 98 poles and clamped endpoints. The millimeter/inch reference supports remain nonperiodic. STEP face transfer calls periodic surface conversion after coordinate scaling; JS previously tested its source coordinates. Face-transfer wrappers now carry that working scale, and conversion shares the reference-derived geometric closure evaluator instead of duplicating its approximation. An extracted complete face now passes all three units. In the original complete foot assembly, actual differences fall from 18 faces to eight. A broader new five-face regression still exposes a separate isolated inch-output discrepancy and is intentionally unresolved; the pre-existing artificial periodic-iso tie test also still fails. These failures must not be relabeled as passing controls.

### Shared tolerance units, planar coefficient provenance, and spherical mesh repair replay

Working-unit periodic conversion also needed B-spline curve evaluation's inclusive flat-knot extension at natural endpoints for single-span periodic supports. Eighteen code-owned reference control-net comparisons pass across U/V transposition, three closure gaps, and three output units. The remaining inspected BAPL spline control nets match reference exactly.

The next BAPL divergence was its root 3D bounding box gap: reference retained `0.0000720757124900372` working units on a shared straight spline pcurve, whereas the early JS tolerance scan used a slightly reprojected 3D curve interval. Bounding-box callers supplied `workingLengthScale`, but the range projection read only `lengthUnitScale`. The scan now transfers the interval with the active working scale. Face precision resolution also always publishes the serialized working topology repair scalar when it was absent from the early caller. The reference 23-point validation tolerance now matches exactly in millimeters, inches, and feet. Seven remaining spline face differences disappear in the complete BAPL foot assembly; nine related controls pass, with the previously observed isolated periodic-inch regression still failing.

BAPL's final planar difference allocated two extra frontier nodes. The reference mesh healer changed the two incident pcurve endpoints before registration. JS sampled spline UVs in working units but retained the original source-unit pcurve descriptor on those samples; the second shape traversal wire-order check then compared spline coefficients and analytic pcurves in different units and skipped the expected endpoint connection. Samples now retain their actual working pcurve coefficients. The complete original BAPL foot output passes all 44 meshes, including unused nodes and hierarchy. Six generated mixed planar controls pass, although the newly extracted isolated planar regression exposes a separate unused-node position discrepancy in millimeters and remains unresolved.

Reference diagnostics now expose selected face discretization status, caught mesh exceptions, and the face boundary checker's retained pcurve chains/deflections, under `recordShapeHealing`. They establish that rear's two empty spherical faces reach face discretization with status `6` (Failure plus self-intersecting wire), after all five amplification rounds. The checker examines stored increasing-parameter pcurves, even when their classifier traversal is reversed. JS already detected the same intersections when given those chains, but amplification was implemented only for planar owners.

The spherical replay now follows mesh repair's five rounds: divide each intersecting edge's working deflection by three, enforce reference linear tolerance/minimum mesh size, use the previous polygon's node count as the tessellator minimum (plus the reference reader's outer-wire two-edge rule), and run every retained owner's pcurve split test. Reference and JS match all round-by-round node counts and edge selections; maximum compared parameter difference is below `1e-12`, and retained working face budgets match exactly. Shared spline and cylinder owners consume these parameters. Failure is checked before sampler dispatch so a fallback cannot refill a failed face. Thirty varied spherical controls pass. The complete original rear foot output passes all 40 meshes, including unused nodes and hierarchy. A newly extracted six-face regression also exposes a separate millimeter mismatch and remains unresolved rather than weakening its complete-output assertion.

The immutable reference checker artifact from 17:18:17 has WASM SHA-256 `2501aa20d8201aa446f9abc255e809e169baacede478ce70abf141cc849b66bd`. These diagnostics do not alter reference algorithms; default build artifacts were not overwritten while existing tests ran. The 15:30:49 consolidated suite completed with 2,749 passes, 25 failures, two cancellations, eleven skips and five TODOs out of 2,792 tests, before the new tolerance/wire/amplification fixes. The 16:37:15 src suite is still running.

The 17:35:47 source checkpoint manifest is `4c1fb899b89263c8b0047f002dbf31ba86751937c6c4008121d8f61dd6d5aafd`. Complete default/inch/foot gallery audits now use this snapshot. Browser tabs were reloaded at approximately 17:33 with the new source; completion and visual inspection are pending. Gallery success at a few parameter sets does not establish bitwise or universal parameter parity, and the isolated regressions and broader test failures remain open.


### Declared-line projection, spherical frontier retention, and extrema MINMAX

The isolated planar regression now passes all six placement/unit comparisons. Its first remaining divergence was the root box gap: a declared 3D line must retain its supplied origin/direction and transferred parameter interval, whereas the POLY_LOOP branch constructs a line from its endpoints. The planar gap scan now follows that distinction. Reference line parameter projection also uses line parameter recovery's dot product without dividing by the rounded squared direction magnitude. Ten line-transfer/planar controls pass.

The isolated spherical regression now passes all six placement/unit comparisons. Reference line fitting rejects a spherical endpoint line when periodic repair requests recomputation; JS had ignored that return value. Reference registration also preserves unused frontier nodes and registers stored canonical pcurve chains before applying reversed links. Spherical replay now uses those canonical allocations and retains the registered frontier prefix. Ninety-three varied spherical controls pass after these corrections.

The 17:35:47 default and inch audits both completed 88/88. Both browser tabs completed at approximately 17:33 (default 68/68; AP203 108/108), with no errors or difference badges. The broader 88-model foot audit is still running and exposes additional PCB differences in A14AB4P, ESP_12, LQFP64, PDFN5x6, SO16NB, and SOP-8; this supersedes any inference from the narrower AP203-only foot coverage.

For A14AB4P's foot extrusion, the first divergence is the generated pcurve endpoint. point-to-surface distance extrema defaults to MINMAX. The reference reader's maximum-grid pass reaches a closer stationary root at U=0.7110898315245857, while the minimum-only JS pass retained U=0.7110898297735556. The shared surface-extrema implementation now replays the reference eight-neighbor maximum pass, including padded distance -1 and non-strict comparisons. A direct reference projection oracle returns the same selected root and all four retained extrema. Complete original A14AB4P foot output passes. A minimal extracted regression passes two coordinate placements in three units; the earlier frozen source fails both foot cases. Broader projection controls and current default/inch audits are in progress; no overall parity claim is made.

The 18:12:45 immutable source checkpoint manifest is f8a8aac5ee013bfd224ca21cf8f26d2d4c211524a924f3585185e28875614e3d. The ESP_12 foot comparison is running against this implementation. The older src suite remains in progress and is not verification of the latest changes.

The initial shared MINMAX change was too broad: the 18:12:45 inch audit regressed 0805 and C0805. Reference surface analysis explicitly sets its point-to-surface distance extrema general-surface flag to MIN, while point-to-surface extrema dispatches extrusions/revolutions to separate distance extrema on an extrusion/distance extrema on a surface of revolution instances whose own point-to-surface extrema search objects retain MINMAX. JS now follows this reference dispatch distinction. C0805's complete inch output passes again; the separate no-maximum diagnostic also restores complete 0805 inch parity. Seven focused extrusion/revolution/singular checks pass. The 18:12:45 audits were stopped and are superseded by fresh default/inch audits on the 18:17:31 checkpoint (manifest a14e5f8459222a1ee2358f329d52b45b8901307f854a6360327f38d0e00ff3eb). A new required npm run test:src uses that immutable source and the private reference diagnostic artifact.

The older 16:37:15 src suite completed: 2,743 passes, 26 failures, zero cancellations, eleven skips and five TODOs out of 2,785 tests (6,119 seconds). It predates the subsequent working-tolerance, planar-wire, spherical-healer and extrema-dispatch changes. Its remaining failures include exact counts in older low-level sampler tests and oracle/infrastructure checks; none has been dismissed or rewritten merely to match the implementation.

PDFN5x6's foot differences are isolated to spline faces 247 and 342. Their transferred control nets match reference exactly. Face 247 also matches every retained boundary XYZ, but its generated boundary pcurve UV first differs at the first interior sample of edge 5208 (about 8e-9 in UV). This places the investigation before control-node triangulation or normal serialization. ESP_12 foot still differs in a planar board frontier and repeated spline/plane faces; reference retains 21 unused board frontier nodes that JS currently uses in triangles.

The 18:17:31 dispatch regression now passes complete A14AB4P six placement/unit comparisons plus complete original 0805 inch output. Reference diagnostics were extended by extracting the existing extrusion projection trace into a shared surface projector and allowing TraceBSplineSurfaceNewton to project an explicitly supplied curve. The immutable 18:24:05 artifact has WASM SHA-256 2cb0be98eeef5bafb5b0af660aa46987d79e51b79b68ad3e4e9eca03b0f06ac8 (8,125,062 bytes). Original reference meshing algorithms are unchanged; default artifacts were not overwritten.

The direct reference surface diagnostic reproduces the original PDFN5x6 pcurve poles exactly. Its first differing projection shows that point-to-curve projection / seeded curve projection accepts bounded natural endpoints within linear tolerance before extending the adaptor, even when requested projection precision is tighter. The iso projector now applies that reference endpoint gate. A code-owned regression exercises both axes, both endpoints, three geometry scales and three precisions against reference, including cases where both endpoints lie within linear tolerance and reference retains the lower one.

A second divergence on another boundary shows reference point-to-curve distance extrema completing with zero extrema. JS instead fabricated a candidate by clamping a Newton iterate to the range boundary despite a nonzero stationary-distance residual. That unsupported fallback was removed; the reference reader's existing segment/local projection fallback now receives the empty result. Six generated monotonic curve cases verify empty reference extrema across two degrees and three scales. Seventeen related projection/owner controls pass. Both directly inspected pcurves are now within 5e-11 of reference, but complete PDFN5x6 foot output still has two differing faces (247 and 2595); this remains under investigation.

The broader frozen 17:35:47 foot audit completed 82/88, with the six previously listed PCB failures. A14AB4P is fixed on newer source. The 18:17:31 full suites and galleries precede the endpoint/empty-extrema corrections and must be treated as checkpoint evidence only.

The remaining PDFN5x6 pcurve divergence exposed interval-based point-to-curve extremum search's strict upper interval membership: U0 equal to the complete upper bound is not inside any interval (`U0 < intervalUpper`). Reference tries the last interval once but leaves its cursor past interval count, suppressing neighboring interval visits. JS previously visited those neighbors and retained an unrelated knot extremum in curve projection's fallback. The shared C2 attempt builder now retains the reference reader's upper-bound cursor behavior. Complete original PDFN5x6 foot output passes all six meshes, including unused-node retention, normals, oriented graph, and hierarchy. The added complete-output regression also passes millimeter and inch output. Nineteen combined spline projection/owner controls pass; eight new/existing reference diagnostic controls pass against the 18:24:05 artifact.

The 18:17:31 default gallery completed 88/88; its inch audit has reached 80/88 without a failure. These checkpoints precede the newest iso/empty-extrema/upper-seed fixes. The new 18:39:35 immutable source manifest is b69dd8cdfb3a491be65b19c013073483ec2a5984c33a1367ac429203453f5022. Fresh default/inch audits use that snapshot, and browser tabs were reloaded against the current source at approximately 18:40. Latest SO16NB foot remains differing, and ESP_12 / LQFP64 foot and the isolated working-unit regressions are being rechecked. No overall parity claim is made.

ESP_12's board frontier first diverges before meshing. Its source wire has 148 edges; reference publishes 132. Raw retained pcurve values and parameter ranges match exactly, and replaying the existing JS mesh healer with the reference reader's 132-edge order reproduces every healed reference UV. Reference transfer first binds vertices within linear tolerance, then edge construction marks a closed retained interval degenerate when its midpoint is also within linear tolerance. The unprocessed reference shape retains 148 topological entries (sixteen degenerate entries have no source binding), while connected wire traversal visits 132; after topology repair both topology and explorer contain 132. This corrected the earlier shorthand that transfer simply deletes those source edges.

The general planar transfer now retains confused vertex identities/coordinates, removes these collapsed planar curve edges whose supplied planar pcurves are discarded referencely, and preserves the original interval when a surviving curve's vertices are newly confused. The working-unit linear tolerance constants and midpoint test come from STEP edge loop transfer, edge construction and short edge detection, not sample counts. The isolated board comparison matches all 111 referenced vertices, all 109 triangles, and normals; its allocation still retains the reference reader's 132 frontier slots with 21 unused. A new topology-plus-complete-output regression passes 24 generated combinations of edge gap, line parameter origin, and output unit. Twenty-four additionally rotated/translated output comparisons pass. Seven related planar controls pass; the previously failing shared-planar-healing regression remains failing (three source buckets versus two expected) rather than being adjusted. Full ESP_12 foot and SOP-8 foot rechecks are running.

The complete ESP_12 foot recheck now matches the board mesh, including its seventeen formerly differing planar faces; all remaining 473 face differences belong to eleven repeated component meshes (43 B-spline faces per occurrence). This is a partial fix, not whole-file parity. LQFP64's foot run completed with 315 differing faces, mostly unchanged counts but differing spline positions/normals; SOP-8 foot still differs and needs its own first-divergence trace.

Additional generated near-closed B-spline loops initially exposed a millimeter coordinate discrepancy. Reference TARGET_STEP_POINT logs proved that the fixture helper emitted lowercase exponent tokens (`1e-8`), which geometry kernel parsed as zero before any geometry transfer. The helper now emits valid real literals (`1.E-8`) while preserving quoted labels. No production parser normalization was added. With valid STEP input, all six curved-loop unit/gap comparisons and all 24 rotated/translated linear comparisons pass. The topology/output regression now also verifies that near-coincident endpoints do not remove a noncollapsed B-spline support and that reference face splitting is retained.

The 18:39:35 default and inch audits both completed 88/88. The approximately 18:40 browser reload completed AP203 108/108 and PCB 68/68, with no errors or difference badges; visible paired renders were inspected in /tmp/root-ap203-gallery-1846.png and /tmp/root-pcb-gallery-1846.png (the latter captured during processing). These checkpoints precede the latest planar degenerate-transfer fix and valid-fixture update.

### 2026-10-20 19:16 — sub-resolution NURBS range scaling

The first differing operation for the repeated ESP_12 foot component face 21054 is parameter scale calculation. All four reference/source pcurve coefficients and edge polygon counts match, and the nine generated range candidates match. Reference measures V length `8.333333333333283e-6` but substitutes denominator one because this is below its parametric V tolerance; JS divided by the measured length and produced delta V about 120000 instead of one. This changes the Delaunay candidate decisions. Replaying the reference tolerance condition gives the isolated reference 21 nodes/20 triangles (previously JS 22/22). The complete assembly comparison is still running; these isolated counts do not establish complete parity.

B-spline range scaling and frontier node allocation now share the reference parameter tolerance calculation. The new code-owned regression checks both axes, polynomial degrees one and two, lengths below/at/above the threshold, and millimeter/inch/foot outputs: 36 cases compare reference trace scales and complete public mesh results. All pass, together with four frontier allocation controls. Running the regression against the preceding frozen source fails on the first case (`111111.11111111111` versus reference delta one), establishing that it exercises the missing rule.

The 19:05:49 checkpoint (`8d466ea8e36db9a6ad9bbceac833e27630770fee242eb9e1ee3bed61b5b23e43`, 1188 files) is running consolidated tests and complete default/inch plus AP203-foot gallery audits. The newer 19:15:58 checkpoint (`74d163c27f327bd5a7ece10e896ebdd2264c735220de1b576ffcf1af10c4e2c6`, 1189 files) includes the range correction and generated regression and is running `npm run test:src`. SO16NB still differs in foot output, beginning on planar faces; reference/source traces are being compared next. No release or exact-parity claim follows from these partial checks.

### 2026-10-20 19:26 — complete ESP_12/SO16NB foot parity and planar checker units

The complete ESP_12 foot comparison now passes all 41 meshes, including normals, connectivity, unused allocations, structure and hierarchy (`/tmp/root-esp-foot-range-tolerance-complete-comparison.json`). Its 473 remaining face differences disappeared after the reference sub-resolution range-scaling condition.

SO16NB's first divergence was an extra JS mesh repair amplification round. With identical initial edge parameters, the reference face boundary checker reported no intersections while JS tested source-unit planar UVs and reported two. Replaying the same wire in working UV units removes that discrepancy. Planar amplification now builds projected B-spline pcurves from scaled poles, keeps analytical pcurves in their original working units, and scales the face-deflection area threshold consistently. This matters because reference segment classification has a fixed parametric coincidence tolerance; scaling only the area threshold cannot preserve its classification. The complete SO16NB foot output passes all 17 meshes (`/tmp/root-so16-foot-working-checker-complete-comparison.json`). Its new complete-output regression passes millimeter/inch/foot and fails against the preceding source. Ten varied planar amplification controls and the generated degenerate-transfer controls pass.

The 19:05 AP203-foot audit completed 54/54. The reloaded AP203 browser reached 108/108 with zero errors/difference badges at 19:25; this browser load includes the range correction but predates the subsequent planar-checker correction. Default/inch 19:05 audits are still running. A new complete foot audit uses checkpoint 19:25:41 (`119b237cbf7c2d30dc571a1dcff1310e81b20aff46f5c7acbdc58c131d85d21e`, 1190 files). LQFP64 and SOP-8 remain open; exact global parity has not been established.

### 2026-10-20 19:40 — nonlinear retained-owner validation and diagnostic provenance

The reference topology diagnostic now exposes `pcurveBspline` coefficients per owner, avoiding shared-edge traces that retain a later owner's projection. The immutable artifact is `/private/tmp/comparison-reference-control-filter-20261020-193351/comparison-loader.js`; WASM SHA256 `3cdad3de6509ac0f9816850afef2d6e6a5f688e8df98a20459ae3d25a94919f8`. Three diagnostic controls pass, including polynomial owner pcurves and periodic support control nets. The earlier isolated periodic-control-net diagnostic failure used the older default build without its requested surface field; rerunning with the correct private artifact passes. No reference meshing algorithm was changed.

For SOP-8 edge 2865 on owner 2931, all 69 source/reference retained pcurve poles agree within `1.942890293094024e-16`. Evaluating the reference edge validation 23-parameter rule on the working adaptors gives exactly `2.7927452252854217e-6`, matching the reference stored edge tolerance. The previous owner path skipped nonlinear pcurves and fell back to a different projection measurement; the source edge map reported about `1.4604101337851205e-8` in working units. That owner tolerance affects planar co-owner 3D bounding box enlargement and therefore the relative edge budget before any meshing difference. Retained-owner validation now accepts general B-spline pcurves. Its new minimal public-face regression compares two nonlinear owner edges in millimeter/inch/foot and passes; existing straight-owner controls still pass. Full SOP-8 and LQFP64 validation remains pending.

Checkpoint 19:38:41 is `d0763c8eb5a82d698484ad8fe78ac9d5233bb7f68559481d9a905a79498631d8` (1191 files). The 19:05 default and inch audits both completed 88/88; its AP203-foot audit completed 54/54. The default browser reached 68/68, zero errors/difference badges, and both gallery screenshots were inspected. These completed gallery checks predate the nonlinear owner correction. All 28 baseline tests pass after the diagnostic addition. The isolated periodic-spline working-transfer regression remains failing. Superseded 18:17 and 19:15 source-suite processes were stopped to avoid duplicating long checks; their partial logs are not completed-suite results. The 19:05 consolidated run remains active. Exact global parity and a clean full suite are still open.

The post-owner-validation SOP-8 foot audit now differs on only four occurrences of one remaining spline geometry: source faces 3838, 5472, 6550 and 7485. Each has 54 referenced nodes/89 triangles versus reference 53/87. All other faces, including the prior planar face 2886, now compare successfully. Reference face 3838 starts control with 20 nodes and 21 triangles, records 34 control-node events and five iteration snapshots; its decision trace is captured to locate the first divergence. The original LQFP64 context also confirms the earlier budget discrepancy: source working deflection `3.0499555806895165e-5` versus reference `3.052840152055369e-5`; complete output after general owner validation is being rechecked. A 19:25 LQFP64 inch check passes, but predates this latest correction.

### 2026-10-20 19:48 — retain the reference face-wide processed-link map

The remaining SOP-8 face has identical source/reference range scaling, candidate seeds and initial control triangulation. After mapping only referenced nodes, the graph and UVs remain identical through control iterations one, two and three. The apparent second-iteration node-count difference was one unreferenced source allocation, not a graph divergence. In iteration four JS reused an earlier attempted link midpoint and reintroduced a rejected/unreferenced candidate. Mesh refinement tracks processed pairs in one map for the entire face. Once tested, a pair never enters another splitting test on that face. The trimmed B-spline replay had omitted the existing persistent-map option.

That replay now retains the processed-link map for the full face, preserving original node identities after unsuccessful insertion. The isolated face's committed output passes the reference comparator: 53 referenced nodes, 87 triangles, identical connectivity, maximum matched position error `7.866258489732282e-18`, maximum normal error `6.151900680252366e-8`. The unused interior allocation is filtered by the normal serializer, without padding, quotas or target counts. Complete SOP-8 foot output and a dedicated complete-output regression are running. The isolated periodic-spline inch regression still fails after this correction and remains an independent investigation.

### 2026-10-20 — paused at the user's request

The user requested a pause after the 19:55 investigation. Active comparison/test jobs were terminated; partial runs must not be reported as completed. Source edits and reference diagnostic artifacts remain in place; nothing was committed or pushed.

Confirmed completed this continuation: complete ESP_12 foot output (41 meshes), complete SO16NB foot output (17 meshes), and complete SOP-8 foot output (one mesh) pass the reference comparator. The new SOP-8 complete-output regression also passes (202 seconds). The latest frozen source is 19:48:19, manifest `2477f01ceddfffff1190faada6c330b50073c5a66310b668c9230b1e757afc48` (1192 files), including persistent control links. The 19:40 default/inch audits were still running on the preceding owner-tolerance checkpoint; the default audit exposed a ph4m3-st regression. LQFP64's full foot recheck had not finished before pausing. The source/consolidated full suites did not finish; the superseded 18:17 and 19:15 source suites were stopped earlier, and the remaining 19:05 consolidated/19:40 source suites were stopped at the pause. Earlier 19:05 default/inch audits completed 88/88 and AP203-foot 54/54, before the last owner-tolerance changes. Browser screenshots were inspected at 68/68 default and 108/108 AP203 before those last changes.

**First next investigation: ph4m3-st retained stored-pcurve validation.** Its source/reference root budgets agree exactly (`0.014851304191059947`), but JS now overestimates incident edge tolerance and raises face deflection. Edge 3810 on B-spline owner 3770 matches reference tolerance exactly (`0.0038453853967995682`, cubic 35 poles). Its other B-spline owner 5440 still uses a supplied quadratic 65-pole pcurve and measures `0.02635197479410547`. Reference owner 5440 instead retains a generated cubic 135-pole pcurve. Pcurve validation tries reconstructing the pcurve and realigning its parameters when the fixed stored tolerance exceeds `min(1, 2*read.precision)` or edge range alignment fails, and selects the better result. Here the threshold is `2*0.005683 = 0.011366`. The new retained-owner helper returns the raw supplied pcurve measurement before this selection, causing the regression. Implement and compare this reference selection generically; do not exclude ph4m3-st or revert to a degree-based workaround. Useful files: `/tmp/root-ph4-tolerance-source.log` (both owner measurements/pcurves), `/tmp/root-reference-ph4-owner-topology.json` (3770), `/tmp/root-reference-ph4-5440-topology.json` (5440), `/tmp/root-ph4-3770-source.json`, `/tmp/root-ph4-3770-reference.json`, `/tmp/root-ph4-general-owner.json`. Current production `reference-bspline-owner-tolerance.mjs` generalizes validation to all B-spline pcurves; its stored-pcurve replacement selection is the missing next stage.

**Other unresolved reduced regression:** periodic-spline working transfer in inch still fails on a minimal public BAPL subset. Reference/source pcurve coefficients on face 3010 match exactly (including both 69-pole cubic pcurves), and ranges/lengths/deltas match. Source 3D edge 1829 retained parameters differ by up to `7.105427357601002e-15`. The first step-estimate divergence starts at its lower parameter: source `4.6747849075450024e-7` versus reference `4.674784907542834e-7`; source/reference scaled 3D curve poles match exactly. First source step `0.37954130887921345` versus reference `0.37954130887921333`; first and second derivatives differ at the final floating-point bits. The two angular control candidates then differ by an ULP and Watson insertion yields a different graph. Compare reference vertex projection/adaptor derivative operations before changing meshing thresholds. Useful files: `/tmp/root-periodic-3010-current.log`, `/tmp/root-isolated-periodic-control-reference.json`, `/tmp/root-reference-isolated-periodic-owner-topology.json`, `/tmp/root-isolated-periodic-pcurves-compact.json`. `/tmp/root-isolated-periodic-source-replay.json` is 97 MB; avoid dumping it.

### 2026-10-20 — resumed: stored-pcurve replacement selection

The checkout was clean on resume, at `0d8c677`; earlier changes had been committed during the pause. No new commit or push was requested. Reference/source diagnostics reconfirm that the supplied quadratic pcurve of edge 3810 on owner 5440 measures `0.02635197479410547`, above the reference reader's read-precision replacement threshold `0.011366`. Bypassing that supplied curve produces exactly the reference cubic's 135 coefficients (zero coefficient error) and working tolerance `0.0004818906579300744`. Pcurve validation attempts this reconstruction and keeps its lower tolerance. The owner helper now reproduces that precision threshold and replacement comparison, while the face projector retains the selected endpoints. Full ph4m3-st output passes again, including unused allocations and hierarchy. Existing retained-owner controls pass.

Fresh source tests and full default/inch/foot audits were started from immutable checkpoint 21:40:20, manifest `f50ce81148160270e797a31249a39e59760faa59409526370252cf5eba60ee7a` (1192 files). LQFP64 foot is also being rechecked independently. The new replacement regression is being tightened: the first one-owner reduced fixture also passed the preceding source and therefore did not establish regression coverage. The full original model does distinguish the replacement; retain enough owner topology in the regression to preserve that trigger.

The replacement regression now compares complete original-model output in millimeter, inch and foot and passes all three units (`/tmp/root-resume-complete-replacement-regression.log`, 26 seconds). The same test fails against the preceding frozen source (`/tmp/root-resume-complete-replacement-before.log`). The insufficient reduced regression was removed; no count assertion or fixture recognition was added to production.

For the independent periodic projection investigation, the arbitrary-curve reference diagnostic now exposes first derivative-only adaptor evaluation and the actual curve orthogonality residual and derivative result. At the source and reference endpoint roots, and additional parameters in the extended interval, source/reference first derivative, second derivative, normalized function value and derivative match exactly. This rules out those scalar evaluations at the inspected parameters; bracket selection and root iteration history remain under investigation. The diagnostic-only private artifact is `/private/tmp/comparison-reference-control-filter-20261020-214738/comparison-loader.js`, WASM SHA256 `5634c45d6914479519eb6bbecd8117fdd7d7d8cc1c264035090205a8db7cc61a`.

### 2026-10-20 — exact projection resolution and trim endpoint derivatives

The first reduced periodic-curve projection divergence was the search extension, not its scalar root function. B-spline curve parameter resolution caches `B-spline parameter resolution(1)` and multiplies requested precision by that reciprocal. JS divided directly. Reference extension is `0.0015805262297100711`; direct division yielded `0.001580526229710071`, changing the first Brent iterate by `2.168404344971009e-19`. The reciprocal multiplication now reproduces the retained endpoint parameter exactly (`4.674784907542834e-7`). The derivative bound also preserves B-spline curve evaluation's reciprocal-span multiplication. Eighteen generated degree-two/three/five polynomial/rational cases across three units pass the reference oracle; the preceding source fails four of the six grouped regression tests.

The next divergence was curve endpoint test: curve sampling receives the retained topological edge interval and calls local second derivative evaluation at its exact endpoints. JS used the basis curve's natural domain. Tangential derivative evaluators now receive the retained interval. Boundary lookup follows reference U knot span lookup's `parameter tolerance/2` and chooses the appropriate side of an equal/near knot. Thirty-six generated repeated-knot cases match all reference second derivative vectors exactly; all six grouped tests fail against preceding source. The reduced model still fails because its working mesh budget differs by several ULPs (`0.004804412183036376` versus reference `0.0048044121830363735`), despite identical first-step derivative vectors. Raw transferred shape bounds are being traced before making further changes.

The 21:40 full default audit exposed st203-bapl differences, and complete LQFP64 foot validation failed (1025 seconds). Those are open issues, not accepted results. The frozen source suite also reports a shared-conic inch regression. Later projection/endpoint edits are not included in that 21:40 snapshot, so focused rechecks and a new full-suite checkpoint are required.

The reference continuation-grid diagnostic and generic JS grid evaluator now agree exactly across polynomial/rational and uniform-weight inputs, unequal/equal degrees, singleton/mixed/dense span blocks, three working scales, extrapolation and periodic axes. The continuation bounds now use that grid path. All five reduced face boxes and the root working deflection agree with reference exactly; the first curve step and all retained edge-1829 parameters also agree exactly. The direct tensor evaluator was extracted from the existing closure code and shared; existing closure controls pass.

The default BAPL regression was caused by owner validation measuring raw pcurves before periodic wire shift correction. On spatially closed but nonperiodic support 14189, source edge 12440's generated cubic was translated by exactly one U period (`24.6921532366`) relative to the reference reader's stored curve. Extrapolating that unshifted representation yielded tolerance `3185.3644851497415`. Replaying the existing whole-wire shift produces exactly the reference reader's pcurve and tolerance `0.00030542548042356395`. Owner validation now performs that reference wire-level stage before shared parameterization measurement. Complete default BAPL output passes all 44 meshes, including unused nodes and hierarchy (`/tmp/root-bapl-shifted-owner-default-complete-comparison.json`). A dedicated owner-tolerance regression passes all three units and fails against the preceding source. The complete ph4 stored-replacement regression remains passing. An one-face mesh subset passes millimeter and inch but still differs in foot, so its tolerance test is not a claim of complete subset parity.

The 21:40 default and inch complete audits each finished 87/88, with BAPL as the sole failing model before the wire-shift correction. All 28 baseline tests pass after the diagnostic extensions. The reduced periodic mesh still differs: pre-control UVs, graph and both inserted control UVs now match reference exactly, as does the 32-triangle graph after insertion. Subsequent frontier cleanup in the comparison build removes ten triangles; JS retains them. This isolates the next divergence to cleanup state rather than candidate generation. Frontier cleanup checks the original three super-triangle vertex IDs even after auxiliary nodes have been removed; JS currently passes infinity after boundary construction. Reference allocation/cleanup diagnostics are being added to verify whether reused IDs explain the difference before changing that rule.

The cleanup trace confirms that the super-triangle vertex list still contains IDs 65, 66 and 67 after those slots have been reused. The decisive source discrepancy was range-node registration: reference registers all 45 classifier-IN nodes before sorting Delaunay vertex insertion, including nodes whose subsequent Watson insertion fails. JS allocated only the six nodes it successfully inserted, so it could not preserve those identities. Replay now registers the full candidate batch in source order before insertion, preserves the three auxiliary identities, and remaps them when explicitly compacting positions. This is real reference node allocation, with no arbitrary duplicates or target counts. The existing compaction index supplies its retained count, avoiding an extra vertex scan. The static remapping performance guard remains unchanged and passes.

The isolated inch replay now reproduces the complete 32-to-22 triangle cleanup and matching control UVs. The periodic transfer regression advances past inch but still fails in foot; that is the next independent transfer/unit investigation. The one-owner tolerance regression passes all three units, but its complete one-face foot output still differs. New complete default BAPL validation passes 44/44 meshes; default/inch 21:40 gallery audits each completed 87/88, before this correction. The superseded 21:40 source suite and foot audit were terminated to free resources for current-source checks; neither was completed. Their known source-suite failure is the shared-conic inch case. A complete latest-source suite is still required.

### 2026-10-20 — periodic transfer regression passes all units and placements

The periodic transfer regression now passes complete output in millimeter/inch/foot for both original and rotated/translated placements (`/tmp/root-periodic-reference-hunt-regression.log`, 42.8 seconds). Its remaining foot discrepancy began in the raw convex-hull support box. Reference active control point range calculation uses unique knots, knot interval search's strict-less-than interval search, and control point index's periodic multiplicity shift. The former basis-support overlap test included the wrong seam poles at exact interior knots. Reference arbitrary-surface bounding diagnostics confirm the corrected hull, with 48 generated cases over periodic/nonperiodic axes, transposition, three scales, and exact/near-knot trims. The preceding source fails the new generated regression.

The fresh 22:16 snapshot caught an A14 inch regression from pre-registering nodes. The dense extrusion sampler incorrectly required allocated positions to equal boundary count plus successful insertions; reference can retain failed range allocations. That invariant rejected the valid replay and switched samplers. The equality gate was removed, and public extrusion commit now keeps all frontier nodes and only referenced interiors, matching mesh generation's rule. Complete A14 inch output passes (`/tmp/root-a14-registered-node-commit-complete-comparison.json`). Existing registered coordinates are also preserved rather than recomputed during batch allocation. All 13 circular-revolution cases pass after that correction. The shared-conic inch regression now passes after the owner-wire shift fix (`/tmp/root-conic-inch-shifted-owner-check.log`, 64.7 seconds).

The 22:16 consolidated run and galleries use the earlier registration implementation, so its A14 and extrusion failures are superseded by the focused fixes above; they must not be attributed to the current source without rerunning. A new immutable snapshot is being prepared for full validation. Reference diagnostic artifact `/private/tmp/comparison-reference-control-filter-20261020-222249/comparison-loader.js` includes arbitrary surface hull bounds; WASM SHA256 `1192b15514892881fd9b537844d1f2dd467682c6ec5c1ea4f362803e6b51d232`.

Checkpoint 22:27:09 is `2ebb12d59387232f400b2d302d62edebb2dc084fe80e497bc73ea8c231ab8599` (1199 files). Its consolidated suite and complete default/inch/foot audits are running; 22:16 runs were superseded and stopped rather than treated as completed. Five structural/file-size guards pass. Thin-extrusion collapse, shared-parameter extrusion, and complete reference extrusion replay controls pass after commit correction. The one-face closed-owner subset now passes complete output in all three units after the reference pole-hull correction.

The AP203 browser finished 108/108 cards with zero errors and zero difference badges on the 22:27 behavior. BAPL's paired browser metadata agrees at 44 meshes, 15,595 triangles and 13,775 vertices, with all 712 face comparisons matching. The page's pre-existing Autodesk-reference warning is not used to override the user's explicit reference-oracle instruction. An initial screenshot was inspected at `/tmp/root-ap203-current-2230.png`; a focused completed-model render is being captured next.

Additional periodic-adaptor controls exposed a genuine endpoint issue outside the principal period. Curve endpoint test checks the original trim parameter before periodic normalization; U knot span lookup uses B-spline curve's loop normalization, and local second derivative evaluation then normalizes its evaluation parameter through B-spline curve evaluation independently. At exact repeated periods this can select a seam span and evaluate its opposite endpoint. Reference local second derivative evaluation traces confirm that sequence. JS now preserves original boundary identity and both reference normalization stages, including the following span at a lower periodic seam. Nonrational tangential evaluators also retain local second derivative evaluation's boundary point rather than replacing it with a separate point evaluation. Six periodic/rational normalization cases match every reference second derivative component exactly; the 19 combined derivative/projection controls pass and preceding source fails. Complete model controls are being rechecked. These newest two production-module edits postdate the 22:27 snapshot and still need current-source full-suite validation.


### 2026-10-20 — controlled rendering and final node commit

Both browser galleries completed with zero errors/difference badges (68/68 PCB cards, 108/108 AP203 cards). The completed BAPL screenshot was inspected at `/tmp/root-ap203-bapl-complete-2235.png`. Its paired viewports differ at 218 of 235,200 screenshot pixels. A controlled browser render using the actual complete source/reference outputs and the existing viewer materials/camera produces **zero differing pixels** at the same viewport, with all 15,595 triangles drawn. Repeating reference WASM at horizontally shifted viewports produces 85 differing pixels (maximum channel difference 64), and moving SRC there produces exactly the same residual. This demonstrates viewport-dependent rasterization rather than a geometry explanation for that inspected screenshot difference; no rendering workaround was introduced. Diagnostic scripts are `/tmp/root-render-controlled-eval.js` and `/tmp/root-render-viewport-eval.js`.

The 22:27 default audit completed **88/88** with the full retained-node/normal/connectivity comparator. Its inch and foot audits and consolidated suite remain running. That suite exposed a raw direct-spline sampler returning 66 nodes versus the reference reader's 63, although the public gallery output already passed because its serializer filtered unreferenced interiors. The reference triangle collector registers frontier nodes first, then adds each interior node when a triangle first uses it. A shared commit helper now performs that exact collection before direct-spline sample evaluation and for dense extrusions. Failed range-node registrations are retained during meshing, then unreferenced interiors are omitted from the committed sample. Existing CK reference geometry regression passes after the fix; its coverage is being extended to the complete retained graph and recomputed shading directions.

A separate stricter investigation shows 98 BAPL triangles have the same oriented connectivity but different array order. Reordering those triangles to the reference sequence removes all 35 single-precision normal-component differences at affected nodes; this is diagnostic evidence only, not an oracle-based production remapping. Reference element allocation and domain traces have been captured to locate the first ordering divergence before changing code. Current full validation remains required after the periodic-adaptor and final-commit edits.


### 2026-10-20 — reference frontier lineage and repeated range rows

Mixed spherical replay now heap-sorts its initial frontier as Delaunay triangulation does. Its generated six-case unit/orientation regression compares the ordered triangle stream and fails against the preceding source. The remaining BAPL spherical ordering divergence occurred on the fifth insertion: source/reference geometry and element IDs matched through four steps, but the next cavity used different frontier link IDs. The source had discarded stored-pcurve allocation when topology repair inserted a degenerate pole edge. A shared physical-chain helper now retains both original increasing-parameter curves and generated forward pole bridges. The same missing allocation was confirmed in the circular-only spherical path and fixed through the common helper. All 20 mixed-sphere and all 12 circular-sphere frontier snapshots now match reference element IDs. Six code-owned polar-sector cases pass in millimeter/inch/foot, including ordered triangles and exact Float32 normals; preceding source fails.

The spline face's first insertion matched all reference triangles and deleted-link queues. The divergence appeared before its second new node because reference had also retried the first node: surface node generation retained V parameters `[2, 2]`, yielding eight Delaunay vertex insertion entries for four registered nodes. JS deduplicated that batch and discarded updated replay state when an insertion created no new node. Both stages now preserve reference multiplicity and the resulting cavity rebuild. All final element IDs match on the inspected spline face. Six generated trimmed supports, using two interior-knot positions and three output units, now match ordered reference triangles and exact Float32 normals; both grouped regressions fail against preceding source.

Current complete BAPL comparison passes all 44 meshes (`/tmp/root-bapl-reference-allocation-and-repeated-range-complete-comparison.json`), with **zero Float32 position or normal differences** over 13,775 retained nodes. Maximum double normal distance is `3.516999440976217e-16`. There remain 22 triangle array-order differences across four cylinder faces and one plane, with identical oriented connectivity. Forty varied circular-sphere, pole, continuity and multiwire controls pass. The initial seven optional reference-trace suites were skipped because their opt-in environment flag was absent; an explicitly enabled run is now in progress and those skips are not validation.

The 22:27 default and inch complete audits each finished 88/88. Its foot audit still fails LQFP64: two extra vertices/four extra triangles on source faces 44093 and 57266, plus earlier position/normal differences beginning at face 26045. A current selected-face/root-budget capture is running. Its failed consolidated suite was stopped as superseded after the raw direct-spline node-commit failure was fixed; it was not completed. The 22:47 source suite and galleries remain running but predate the spherical lineage and repeated-row corrections. Exact global parity remains open.

While tracing grid generation, an unused baseline branch was found that selected a synthetic midpoint column from an exact U-parameter/knot-count combination. That prohibited topology fingerprint has been removed. The shared collector now always uses the existing reference continuity-interval NURBS splitter, consistent with meshing algorithm selection, for all B-spline entity representations. The opt-in reference trace suites are checking this generalization. Full validation of the latest source is still required.


### 2026-10-20 — LQFP64 bounding-box divergence isolated to an analytic line owner

The complete 22:27 foot audit finished 87/88, with LQFP64 as its only failure. The 22:47 default and inch audits both completed 88/88; its source suite was superseded and stopped without a completed result. The 23:09:40 snapshot (`cc958cede62d6d560f0a50b308f1684b37e84d491b563b88bcc861f61b7dee0a`, 1202 files) started consolidated checks before the subsequent analytic-owner extension below. Its tests had no failures at the last inspection, but it is not a latest-source completion.

A complete reference tolerance census identified edge 27740, shared by plane 27744 and B-spline owner 27821, as the root 3D bounding box gap source: `1.4522856829263808e-5` in foot units. Reference shape bounding box expansion bounds planar faces by their 3D edge curves and enlarges those bounds by healed edge tolerances. The source's later edge-tolerance map already contained this value, but the earlier bounding-box stage skipped retained owner validation for analytic 3D curves. Its gap was only `0.002854280199736951` in source units, producing working deflection `3.0518084679596846e-5` instead of reference `3.052840152055369e-5`.

The existing analytic pcurve transfer produces the reference cubic's 25 poles within `5.440092820663267e-15`, and measuring that retained pcurve gives **exactly** reference `1.4522856829263808e-5`. The retained-owner validator now delegates analytic lines/circles/ellipses to the existing analytic transfer path, using normalized working-unit 3D curves and length-valued line domains, before the same pcurve validation/shared parameterization stages as B-splines. No target tolerance or model identity enters production. The direct owner probe matches reference exactly. A reduced two-owner regression passes all three units and fails against preceding source; eight existing retained-owner, stored-replacement and periodic-working-transfer controls pass. Current full LQFP64 selected-face/root-budget validation is running; no full foot parity claim follows yet.

Optional reference-trace auditing also exposed historical stage/context mismatches. The public shoulder UV test now compares the committed table with the reference reader's committed table, and passes (`/tmp/root-committed-shoulder-reference-trace-current.log`, 67.6 seconds). Its diagnostic capture supports setter-based observers. The generated-grid test now compares complete-shape ordered batches on both sides, rather than isolated reference pre-filter parameters with filtered source nodes; it passes (`/tmp/root-public-reference-generated-node-batch-regression.log`, 45.2 seconds). Other optional projector/derivative assertions remain failing in the broad audit and require investigation; they are not reported as passing or dismissed by the gallery results.


### 2026-10-20 — analytic-owner validation and current audit checkpoint

The selected LQFP64 foot replay now has exactly working deflection `3.052840152055369e-5`. All three inspected faces (26045, 44093, 57266; 72 nodes and 101 triangles) match reference positions, normals and connectivity, with zero Float32 attribute differences. The complete-model foot audit remains pending.

The 23:27:51 frozen checkpoint (`6544725539c654dce9185e5df23a7fd7995649f7093e8437c9cfe6dfa4cb7abc`, 1202 files) is running consolidated tests and complete default/inch/foot gallery audits. This includes the analytic-owner extension. The superseded 23:09 consolidated run and 22:47 foot audit were stopped without latest-source completion.

The enabled optional reference-trace audit completed 128 tests: 96 passed and 32 failed, using mutable source during subsequent corrections. It is diagnostic evidence, not an immutable-source acceptance result. Three projector/derivative checks now compare the same reference/source operation, seed and precision, including reference non-convergence, and pass. Seven pre-control checks now index the full registered position table used by their triangle arrays; their reference graph and visitation comparisons pass. Other optional failures remain under investigation. These test corrections do not alter reference expectations or prescribe implementation counts.


### 2026-10-20 23:57 — reference cylinder allocation and bounded planar line projection

The four remaining BAPL cylinder faces now match the reference reader's ordered triangle stream, with zero Float32 normal differences. Source's single-wire path had replaced physical curve allocation with classifier traversal. Reference mesh initialization visits complete increasing-parameter pcurve polygons, with occurrence direction applied in link insertion. Replaying that allocation matches every reference frontier insertion and element ID on the three initially inspected curves. The shared contractible-cylinder path now also applies wire orientation correction for a single outer wire before allocation. Twelve generated circular/rational-spline trim cases, spanning both tested orientations and all output units, pass exact ordered connectivity and Float32 normal values; preceding source fails. Thirteen existing cylinder controls and five multiwire/shared-circle controls pass.

The planar face's first divergence was before triangulation: its short 3D curve line is inclined to the supporting plane. Planar projection setup (line case, preserving the parameter range) constructs a projected trimmed line, converts it to a degree-one B-spline, and reparametrizes its knots to the original adaptor bounds. The source previously rejected a non-unit projected magnitude and fell back to a positions-only wire. Its two projected poles and retained knots now match reference exactly. The bounded pcurve also supplies a full parametric adaptor to adjacent-wire intersection handling. The local retained UVs, range scale and ordered triangle stream now match reference; a complete BAPL recheck is running. Twelve generated inclined-line cases pass ordered triangles and Float32 normals in both face orientations and all units; both grouped regressions fail against preceding source. Four additional generated projected lines have exactly reference coefficients and every sampled reference UV, without stored oracle tables.

An unused `resolveStructuredBsplineInteriorUvs` routine selected synthetic lattices to satisfy a prescribed target node count. Repository searches found only its barrel export and optimization tests; no importer caller remained. It and those obsolete self-comparison tests were removed, preserving generic lattice/classification tests and the reference NURBS splitter used by production. Seven grid and repository guard checks pass. This removal does not replace a live reference algorithm with another quota.

The 23:27 immutable default and inch audits both completed 88/88. Its foot audit is still processing LQFP64, and its consolidated suite remains active. A 23:48:47 frozen source suite is also active but predates the bounded planar projection and dead-code removal. Neither active suite is reported as a completed latest-source acceptance result.


### 2026-10-21 — stricter output diagnostics and remaining complete-model failure

Complete BAPL now passes all 44 meshes, with zero Float32 numeric position/normal differences over 13,775 retained nodes. All 15,595 triangles have exactly reference order and cyclic start under the complete retained-node bijection (`/tmp/root-bapl-reference-ordered-complete-current-raw.json`). Nine combined cylinder, bounded-line and planar controls pass. The projection coefficient regression also passes reference sampled UVs exactly.

The 23:27 foot gallery did not establish LQFP64 parity: one remaining face, source 28789 (public face 104), has 30 source triangles versus 34 reference, and two missing nodes. The earlier three inspected faces match, but this full-model failure takes precedence over their partial success. Current source and reference full-shape control traces for face 28789 are being captured.

The 23:57:59 checkpoint (`1baac7c4e30cbc4b1718eb1ea2d5df9a19e0ccc6e2f5d15283dae2fb886795d3`) is running default/inch galleries and an enabled optional reference-trace audit. Existing full suites continue on their recorded earlier immutable snapshots.

The parity tool now reports triangle stream order and maximum Float32 component delta in addition to its existing retained-node graph and scalar diagnostics. `tools/audit-gallery-reference-parity.mjs --strict-render` requires the same ordered stream and numerically identical Float32 attributes; signed-zero differences remain separately reported. Eighteen oracle/tool tests pass, including rejection of a sub-tolerance Float32 residual and reordered triangles. A strict default audit is running. Existing tolerance-based 88/88 results do not imply this stricter acceptance: the initial strict 0805 result still has 30 reordered triangles and seven nonzero Float32 normal residuals (maximum component delta one Float32 ULP near unit magnitude). Its first divergence is being investigated.


### 2026-10-21 — complete 0805 strict parity and natural extrusion link order

The strict audit's 0805 ordering differences were on extrusion faces 5951 and 8920. For face 5951, source/reference triangles and element IDs agree through seven frontier insertions; the eighth produces identical connectivity but six different element IDs. Replaying physical stored-pcurve allocation matches all sixteen frontier snapshots. The dense extrusion path now retains physical curve segment allocation, directs those links by the separate material loop, and preserves the classifier loop for range generation and control-domain checks. Both inspected faces match reference order and Float32 attributes. The complete 0805 strict-render audit passes, including all retained nodes, all ordered triangles and every numerical Float32 position/normal component. The strengthened extrusion regression passes and fails against preceding source. Six related extrusion controls pass.

Code-owned finite extrusions exposed the same missing distinction in natural boundary construction edges: reversing the classifier chain reversed the allocated segment sequence. The first differing direct-edge ID appears at frontier insertion twenty; the physical-order version matches all sixty-four reference direct-edge traces. Natural edge registration now keeps ascending-parameter segment order while reversing each material-directed link independently. Twelve combinations of B-spline/circle/ellipse basis, millimeter/inch input and millimeter/foot output all match ordered reference triangles and Float32 positions. Eleven match all Float32 normal values. The inch-input/foot-output B-spline case still has one near-zero normal residual (`1.670281143175251e-17` maximum Float32 delta), despite exact triangle order. It remains open, and no threshold or zero-snapping workaround was added. Thirty-three existing generated-extrusion controls pass before this natural-link correction; their post-change rerun and the new ordered regression are being completed.


### Curve-resolution arithmetic and the remaining foot-unit lead face (2026-10-21)

The 23:57 source checkpoint completed both the default and inch graph galleries at 88/88.
The older foot gallery completed at 87/88: one retained B-spline trim face had 22 nodes /
30 triangles against reference 24 / 34. A full-context capture established equal control decisions
through the first two passes; the first different insertion outcome was the second candidate
in pass two. Its boundary pcurves already differed, so containment tolerances were left unchanged.

The first independent projection sample has exactly equal source and reference 3D coordinates.
Reference diagnostic traces locate the first different arithmetic in an alternating constant-U isoline projection:
B-spline curve parameter resolution caches `B-spline parameter resolution(..., 1,...)` and multiplies the
requested precision by that reciprocal. The non-rational derivative bound also multiplies by the
reciprocal knot interval. JS used direct division in both places. The one-ULP extended-bound
difference changes the root bracket, then the stored pcurve and the strict insertion predicate.
The shared curve-resolution implementation now follows reference operation order. Surface iso
resolution delegates to that same implementation instead of maintaining a duplicate formula.
The reference point projection diagnostic accepts the existing opt-in `traceSteps` point filter throughout
extrema and alternating iso projection; no reference projection algorithm changes were made.

After this correction, the isolated edge has all 23 interpolation UVs and all 25 pcurve poles
exactly equal to reference. The captured face replay, using its captured reference-derived healed
face tolerance, passes complete strict rendering comparison: 24 retained nodes, 34 ordered
triangles, zero different Float32 position scalars, and exactly equal double-precision normals.
This local replay is evidence for the repaired face, not a substitute for a complete public import.
Generated curves and surface isos exercise degrees 1/2/3/5, rational/non-rational weights, three
unit scales, placement offsets, multiple knot spans, and three requested precisions. All 288
resolution comparisons match reference exactly; the prior implementation fails the first generated
non-rational case. The related seven-file projection group passes all 23 tests.

Fresh `src`, foot gallery, and default strict-render gallery runs use checkpoint
`20261021-003351`, including frozen tools as well as sources/tests (manifest SHA-256
`28b52eed433391264e857236b6b8282418e69db977616810b935e400bcbc3b0e`).
Earlier full-suite runs remain active and are allowed to finish. The enabled optional 128-test
trace audit finished at 107 passes / 21 failures; remaining stage/context and geometry differences
need individual investigation. Neither those failures nor the strict-render residuals are waived.


### Shared planar replacements and periodic intersection representatives (2026-10-21)

A connector strict-render audit isolated a swap of two triangles on a planar face.
Replacement lookup reverses a replacement wire's orientation, while
topology replacement iterates stored child order. Reversing that occurrence composes
each child's direction without reversing the child list. JS shared replacement propagation
now follows that distinction. The corrected face's allocated UV nodes and ordered triangles
match reference, and the complete connector passes strict rendering comparison (1,288 triangles).

Code-owned fixtures add a rectangular companion sharing an opposite occurrence of a line
cut by two tangent circular wires. Rotations, offsets, input unit conversion, and millimeter/foot
output exposed two earlier numerical differences rather than being excluded from validation:

- Line projection and domain clipping evaluates the canonical
  periodic interval representative, before shifting the exported circle parameter to its
  original trim. Evaluating after that shift changes line parameters by an ULP.
- Projected edge range transfer projects both line and circle ranges,
  recomputes endpoint values through `first + fraction * span`, and tests linear versus
  projected distances. It also runs after an earlier split has cleared shared parameterization.
  JS previously handled only the circular interior cut parameter. It now transfers the complete
  analytic child range and preserves that state through subsequent splits.

Reference opt-in split-edge diagnostics confirm original and child ranges before/after transfer.
All six generated input/output/placement combinations now match complete reference topology and
ordered triangles. Restoring the previous implementation fails this regression. No counts,
coordinates, thresholds or connectivity layouts are selected by model identity.

The broader shared-topology test initially compared every JS edge with a retained parameter
range against only three selected reference shared curves. An untouched transferred edge also
retains its range, so those were different populations. The test now selects identical shared
curve identities on both sides; all existing reference split-range and vertex assertions remain.

The six-file shared-replacement group passes all 15 tests. Both connector models pass full
strict-render audits after all three corrections. Strengthening the existing tangent/secant
face test to strict rendering also passes all three tests. The matched shared-topology test
passes with all reference range/vertex assertions retained. A fresh consolidated `npm test` uses
checkpoint `20261021-004908`; the later strengthening of that existing test was checked
separately. Earlier long-running immutable test/gallery runs continue to completion.


### Closed-extrusion seam allocation and endpoint provenance (2026-10-21)

The next strict SMD-1004S divergence was a closed extrusion with two rail bounds.
The source and reference frontier graphs and triangle IDs matched all 68 insertion stages,
but direct link IDs first differed at the second insertion. Mesh initialization
iterates every pcurve belonging to a shared edge on the current face. Both missing-seam sides
are consequently registered together before visiting the next rail. The classifier cycle had
interleaved that rail between the two seam sides. Retaining the physical allocation order now
matches all reference link-ID traces for all 68 boundary insertions. The captured complete face
passes strict rendering: 109 nodes, 148 ordered triangles, and equal Float32 attributes.
Across the complete model, ordered-triangle differences drop from 212 to 38, all on spherical faces.

Sixteen generated closed conic extrusion cases vary circle/ellipse basis, both face orientations,
two heights and millimeter/inch outputs. They exposed two preceding issues that are fixed in
the same general path:

- The position-only closed-loop sampler omits a closing coincident point. Reconstructing a
  sample without its curve parameter and pcurve caused periodic wire shift correction to add/subtract periods
  directly on evaluated UVs. The closing sample now retains its actual end parameter,
  stored pcurve and topological vertex position.
- Missing seam repair evaluates the stored pcurve at its last parameter, applies
  nearest periodic offset, prefers a common endpoint, and creates the exact shell assembly
  grid at that coordinate. Mesh repair subsequently joins the rail endpoints to it. The
  generated example's reference selected lower U is 0.73000000000000043; copying the original
  first parameter 0.7300000000000002 misses the first divergence. JS now follows that choice
  And retains the seam endpoint coordinates before range scaling and node registration.

All sixteen generated cases pass complete strict rendering, including ordered connectivity
and Float32 positions/normals; restoring the previous closed-shell implementation fails.
The related fixture helper keeps the original notched companion by default and adds a
code-owned closed companion option. Broader periodic/closed-extrusion checks remain active.

The older 23:27 consolidated test snapshot has reached actual failures as well as time-limit
failures; these are not waived by gallery passes. The 00:33 default strict-render snapshot
completed at 33/88 and predates shared planar replacements and these closed extrusion changes.
It establishes remaining work, not an acceptance result. The latest production changes still
need a complete final snapshot and required-suite completion after the current investigations.

### Spherical pole edge order and transferred projection arithmetic (2026-10-21)

The next SMD spherical divergence occurred before frontier triangulation.
The repair pass walks backward and inserts each degenerate edge before
the following physical edge, using that edge's insertion index. Appending it after the
preceding edge changes the cyclic allocation origin at the closing junction. The
JavaScript healer now preserves reference insertion order, and the missing-seam path
leaves wires requiring degeneration to that earlier healing step. All 22 frontier
insertion stages on the traced spherical face now match reference triangle and link IDs.
Together with the closed-extrusion change, all 10,908 SMD triangles have the reference
ordered connectivity. Very small Float32 normal residuals remain under investigation;
this is not a complete strict-render pass.

A new code-owned pole-sector regression varies two radii, two latitude trims, three
cyclic EDGE_LOOP origins and millimeter/foot output. Its first fine foot failure had
829 retained nodes and 1,582 triangles, with 204 triangles ordered differently even
though the final geometry graph matched. Reference traces located the earlier difference
in isoparametric curve test, before range splitting:

- STEP scales B-spline poles before evaluating the projection lattice. Projecting in
  source coordinates changed interior longitude samples. The spherical projection
  Path now evaluates the transferred curve and support, as the toroidal path does.
- point-to-curve projection expands the trimmed meridian interval using
  curve parameter resolution: `2 * asin(precision / (2 * radius))` when the radius
  exceeds half the precision, otherwise a full period. The previous arc-length
  approximation changed the rounded period used by periodic interval adjustment.
  Endpoint tests and projection now consistently use transferred coordinates.

The reference corrected endpoint is 5.1331853071795859 before periodic normalization.
The source/reference comparison now has identical stored pcurve poles, all 74 classifier
UVs, range bounds/scales and all 755 accepted generated UVs. All 24 generated cases
pass strict hierarchy, geometry, ordered triangles and Float32 positions/normals.
The original implementation fails the regression; no tolerance or count budget was
changed. The old four-edge / three-circle / one-B-spline sampler fallback was also
replaced with the shared physical-pcurve allocation and range insertion path, removing
its topology fingerprint. Existing varied mixed-sphere controls are checking this
replacement alongside current closed-extrusion controls.

### Stored triangulation points and placement before normal accumulation

SMD's remaining B-spline normal differences began in final point reconstruction:
`buildTrimmedSurfacePolygonSample` used the generic derivative evaluator's position,
whereas surface point evaluation registers the surface adaptor's cached point evaluation.
The four interior nodes of the inspected bicubic support differ by up to
1.57e-16. Cached point evaluation reproduces all four reference coordinates exactly. The reference
B-spline trim replay now evaluates transferred poles with cached point evaluation, retains those
working positions through serialization, and uses them for float normal accumulation.
This avoids dividing by the transfer scale and multiplying again before computing
normals. Frontier nodes retain their curve-polygon positions.

Thirty-six code-owned surface cases vary almost-flat/curved support heights, rigid
coordinate permutations, face reversal, and millimeter/inch/foot output. They all
pass complete strict rendering. The preceding implementation fails twenty cases;
the strict regression fails two of its three height groups against the frozen
preceding source. No assertion or tolerance was relaxed.

The last six normal differences were on placed planar/cylindrical faces. Reference
node collection stores occurrence-space points; face mesh attachment
transforms them by the inverse face location before face serializer computes normals.
Computing directly on the original local coordinates skips this observable round
trip. JavaScript now replays that location conversion before normal accumulation,
using the working occurrence transform. The existing 3D transformation-order rigid
inverse is shared with placement reconstruction.

An opt-in `TraceTriangulationLocation` diagnostic exercises the actual reference
face mesh attachment and vertex normal calculation on arbitrary nodes.
Fifty-four generated combinations of rotation, translation, unit scale and support
height have exactly equal stored coordinates and double-precision normals. Ten
combined placement, cached-node, extrusion, cylinder and spherical tests pass.
Complete SMD now passes strict rendering for all three meshes: exact triangle order
and equal numerical Float32 positions/normals. This supersedes the earlier SMD
normal limitation above, but does not establish complete gallery acceptance.

The 23:27 frozen consolidated suite finished with 2,864 tests: 2,818 passed,
30 failed, 11 skipped, zero cancelled (about 114 minutes). Its failures include
actual geometry/count assertions, obsolete removed-helper contracts, and time limits.
They remain a separate investigation; this older snapshot predates the fixes above.

### XYZ provenance before normalized UV storage

The first 01:25 strict-audit failure, C3.5A, has equal normals and ordered triangles
but two differing Float32 position components near zero. Reference accepted range nodes
at V=0.5 and evaluated XYZ before storing normalized UVs. Its final triangulation
exposes V=0.49999999999999994 after inverse range scaling. Re-evaluating at that final
UV changes X from reference -4.431856995879105e-18 to 7.030311666236594e-16 on one node.
The other affected node has the same lifecycle difference.

The generic scaled triangulation now carries each node's original evaluation UV
separately from its stored/exported UV. Pre-registration appends that provenance;
control insertion preserves it for existing IDs, including retries after rejected
insertions. Node compaction selects it with the same retained source IDs as topology.
B-spline XYZ is evaluated at the original registration UV, while the final UV remains
unchanged. Complete default C3.5A now passes strict rendering. Twenty-four centered,
code-owned surfaces varying trim bounds, curvature, coordinate permutation and output
units remain strict passes; these are controls, since the preceding source also
passes them. The public reference regression captures the cancellation-sensitive case.
C3.5A inch/foot still have near-zero normal differences, so default success does not
establish its complete parameter coverage.

The reference-trace packing failure in the old consolidated run came from the test face
extractor retaining typed-array slices as nested non-Array objects. It now converts
slices to ordinary numeric arrays before flattening; reference values and assertions are
unchanged. The original-meshing-pass reference/dist comparison now passes. Two existing
Source-contract checks were reading the former implementation module rather than its
new extracted module; correcting that path preserves all their assertions. The seven
combined reference packing, ordering and lattice checks pass. The 01:25 frozen full run
predates these test-only corrections and original-evaluation-UV retention.

### Shared triangulation location across assembly occurrences

ESP_12's first occurrences match strict rendering, but later placed copies initially
had small normal differences with unchanged ordered triangles and Float32 positions.
Shape selection resets each face location before deduplicating it;
only the first occurrence of that topology reaches meshing. Face mesh attachment therefore
stores one set of local nodes, reused under subsequent occurrence locations.

The opt-in `recordTriangulationStorage` output diagnostic records request-local storage
identities, the actual triangulation location and untransformed stored nodes after the
ordinary import. Four inspected occurrences share storage ID 1 and exactly identical
local nodes despite different rotations/translations. Their source-face identity is
also identical. Reference public normals on the first and later same-rotation occurrences
are exactly equal; JavaScript had recomputed their location round trips independently.

Root meshing settings now retain the first meshing owner's working location per shared
topology, in the same reference ownership order already used for shared edge polygons.
Normal accumulation reuses this storage location while output directions retain the
current occurrence transform. Selected circular faces under three varied placements
now match reference strict output; restoring per-occurrence storage fails two placements.
Eighteen code-owned shared-surface assembly cases vary curvature, rotation, translation
and millimeter/inch/foot output; all pass full strict rendering. The preceding source
fails fourteen cases. The fixture wrapper uses ordinary STEP assembly relationships and
one shared geometric definition, with no model-specific production handling.

The full ESP_12 recheck has equal geometry graphs and no strict face differences after
this correction. Whole-mesh retained-node strict comparison is recorded separately.
The 01:25 strict gallery continues on its immutable earlier source, so its ESP failure
remains an earlier checkpoint result and is not silently rewritten.

The whole-mesh ESP_12 retained-node comparison also passes strict rendering: all 41
meshes, including unreferenced retained nodes and hierarchy. The first-owner location
fix is not just a selected-face result.

Triangle data lookup also reads XYZ from the persistent
node map while reading UV from normalized storage. Deflection control now uses the
retained original evaluation UV for node XYZ and the stored UV for angular evaluations
and midpoint construction. In the complete C3.5A trace, all 4,629 source/reference control
decisions remain aligned; all 1,977 emitted support-point comparisons involving an
independently rounded stored UV match reference XYZ exactly. The reference runtime regression
checks these comparisons without prescribing a target count.

### Transferred curve XYZ retained through shared polygons

The remaining C3.5A inch/foot normal differences started at boundary XYZ, before
normal accumulation. Reference evaluates transferred geometry: B-spline poles and
circular origins/radii have already been multiplied by the working-unit scale.
Evaluating source geometry first and multiplying the result changes cancellation
and rounding. Curve tessellator retains those evaluated points;
3D edge sampling replaces only the polygon endpoints with
topological vertices. B-spline interior points use the adaptor's cached point evaluation, whose
operation order differs from the direct curve evaluator.

Immutable point provenance now retains transferred XYZ separately from source
coordinates. It survives sample copies, planar wire deduplication, shared override
publication and worker structured cloning. Stale coordinates or another unit context
reject the provenance. The serializer consumes retained XYZ directly, avoiding a
divide/multiply round trip before normal calculation. Circle source coordinates
remain unchanged for existing pcurve projection; their retained working XYZ comes
from the transferred frame at the same retained parameter.

For four traced circular edges, source evaluation followed by scaling differs on
20, 21, 15 and 19 interior points; transferred-circle evaluation matches all reference
interior points exactly. The corresponding B-spline adaptor evaluation likewise
matches every traced interior point. Complete C3.5A now passes strict rendering
in millimeters, inches and feet, including all ordered triangles, numerical Float32
positions/normals and unused-node retention. Ten focused rendering/provenance controls
pass after the circular correction. The 01:55:40 immutable source checkpoint
(manifest SHA-256 `67ecd8157cdf92ba98becc3ee3b763f9df8e10a03467f804c93fb09c67e11866`)
is undergoing a fresh complete strict gallery audit; earlier gallery snapshots do
not establish the current revision's acceptance.

The planar donor path also contained a prohibited exact edge/control-net fingerprint
with an occurrence-distance gate. Those predicates and their exclusion were removed
rather than preserved under a different name. Shared B-spline polygons use the
existing reference 3D tessellation floor and all owner pcurve refinement. Complete 0805
passes strict rendering after removal, and again after the transferred XYZ changes.
The full LQFP64 foot recheck is still running; no outcome is inferred from that job.

### Closed spherical spline seams and replacement-interval validation

The 01:55 strict gallery completed all 88 models with 54 strict passes and 34
remaining failures. That frozen revision predates the closed-spherical-spline work
below. Both browser galleries also completed (68/68 PCB cards, 108/108 AP203
cards), with no face-level geometry mismatch summaries. Those browser summaries
do not check all strict rendered attributes. Screenshots are retained separately
under `/tmp/comparison-pcb-current-gallery.png` and `/tmp/comparison-ap203-current-gallery.png`.

The LQFP64 foot import after donor-fingerprint removal completed with equal reference
geometry on every face. Strict face comparison still reports normal and triangle
order differences. It predates the working-point metadata changes and is a control
for removal of the fingerprint, not current strict acceptance.

In jack_in_the_box inch, the closed spline sphere cap subtracted its sampled
minimum U and always opened through the north pole. Reference preserves the stored
pcurve's seam residual. Removing that normalization aligned every accepted interior
UV. Reference physical allocation then required the full stored spline polygon, both
pcurves of the shared generated seam, and the degenerate pole bridge; classifier
traversal has a different order. Replaying these allocations, heap insertion,
mesh repair endpoint ownership and the working metric produced the complete
ordered reference triangle stream for the inspected inch cap. The full related public
regression advances to a separate foot extrusion failure (reference mesh 24, four
extra triangles); it is still failing and has not been waived.

Code-owned rational latitude curves exposed the broader reference rules.
Wire validation selects the pole from oriented winding;
missing seam repair compares the original endpoint with a fictive degenerate pole wire.
The common endpoint within parameter tolerance wins before the exact zero endpoint.
Shell assembly intersects the retained pcurve with the selected periodic grid and
tessellates each replacement independently. These caps now use that general path
instead of forced north-pole geometry or normalization to a sampled minimum.

The reference generated case also exposed tolerance validation on the replacement
interval. Its complete stored pcurve measures 5.178977428567544e-15, while the two
replacement intervals measure 0.0005884106940296557 and 0.004509070973562502. The
latter equals the reference edge/shape tolerance exactly. Spherical owner tolerance
preparation now measures the stored pcurve on each shell assembly interval using
edge validation's 23 weighted samples and enlargement factor. This raises
face deflection through the existing tolerance propagation, with no fitted density
or target node counts.

Working XYZ is retained for generated meridian spline samples and sphere interior
nodes. Periodic spline splitting retains the sampler's adaptor XYZ rather than
discarding it and reevaluating in source units. Parametric orientation also preserves
the reference winding of triangles collapsed in XYZ at the pole. Twenty-four generated
cases vary radius, latitude, seam phase, face orientation, coordinate permutation,
translation and millimeter/inch/foot output; all pass complete strict rendering,
including retained nodes and triangle order. Focused tests also exercise an actual
structured-clone boundary for shared circular/B-spline polygons. Broader current
validation and the remaining strict gallery failures are still open.

### Closed extrusion endpoint ownership and point projection distance ties

The remaining foot regression first diverged before control: both rails were
forced to one seam U, discarding the ellipse's exact zero and its retained working
V snapshot. Reference retains zero at one endpoint and an 8.881784197001252e-16
residual at the other. The reference trim grid and the sampled rail bounds are
separate: parameter range update limits an overshooting
periodic span to the geometric trim period. Using sampled extrema as that
geometric period prevented the update.

Closed extrusions now carry shell assembly's selected U trim domain, preserve
working V bounds, and apply the existing mesh repair endpoint-ownership algorithm
to complete rail/seam chains. Simply removing every endpoint adjustment was
insufficient: a code-owned thin ellipse extrusion showed that reference owns both
endpoints at the generated seam's U in that traversal order. Sequential reference
healing handles that case and the asymmetric foot residual without geometry- or
unit-specific dispatch. All sixteen existing generated closed-extrusion cases
remain strict passes. This replaced the interim regression reported during the
range investigation.

For the inspected foot part, reference range minima/maxima and both range deltas
now match exactly. Every control iteration has the same node count; the output
drops from 3,673 to the reference 3,669 triangles and has equal geometry. The final
eight triangle-order differences traced to one projected U lattice sample.
`TraceExtrusionCurveProjection` plus existing Newton surface projection diagnostics showed
identical Newton seeds, iterates and successful status, but point projection keeps
the original extremum when the recomputed distance is not strictly smaller.
The former generic closest-curve fallback retained the Newton parameter anyway.

A general analytic-extrusion point projection fallback now performs reference extremum
selection, strict distance comparison, the possible-local normal test and
isocurve projection's strict replacement policy. Constants come from
point-to-surface projection; default precision comes from pcurve construction's
constructor. All 135 pcurve poles now equal the isolated reference oracle. Both
inspected public rails match every reference pole at four coordinate scales
(1/304.8, 1/25.4, 1 and 500), eight comparisons in total.

The complete affected foot part, including all three faces and retained nodes,
now passes strict triangle-order and numerical Float32 position/normal checks.
The existing shared-meridian public regression passes at every requested unit,
and a new strict public regression covers this foot part. The four combined
projection/allocation tests pass. Transferred ellipse sampling and closed rail
working XYZ also follow reference evaluation-before-placement: all 53 inspected
ellipse interior points and all 104 inspected spline interior points equal reference
world-space points after the reference placement; scaling source evaluations first
differs at six and twenty-nine points respectively.

An additional scratch experiment with code-owned cubic curves on analytic
extrusions still has internal binary64 pcurve-pole differences in several scale
combinations. It is not asserted as complete internal projection parity. Its
input and oracle remain in `/tmp/root-generated-extrusion-point-projection-probe.mjs`
for a subsequent first-divergence investigation. No tolerances, counts or expected
outputs were changed to hide these differences.

The 02:18:35 source checkpoint (manifest SHA-256
`0819380f6fcac9e485494c7f8099d9defac37dfa04bb2c5b66d61e306e93cef4`)
completed the default strict gallery at 54/88, with 34 remaining failures; it
predates the extrusion fixes above. Its required `npm run test:src` run
continues on frozen code. The older 23:48 src run completed with 2,837 tests,
2,797 passes, 24 failures, 11 skips and zero cancellations; its failure list is
not a current-revision result. Full current acceptance remains open.

### B-spline fallback point evaluation sampling and boundary parameter equivalence

The default PDFN5x6 strict audit initially differed on source faces 247 and 342:
geometry was equal, but eight ordered triangles and several Float32 normal
components differed. The first divergence on face 247 was interpolation sample
12 of edge 5208. Its 3D source point, extracted iso poles, root parameters, and
Newton surface projection trace agreed. Isocurve projection then rejected an improvement which reference
accepted because JS retained a different extrapolated iso point.

Polyline projection samples the curve at the requested parameter.
JS sampled the second derivative root-state point instead. At the exact resolution-extended
adaptor endpoint, reference Value uses local position evaluation, with different rounding from
local second derivative evaluation. Switching only the fallback sampling to the existing reference adaptor
point evaluation evaluator made all 47 projected poles of edge 5208 and all three face-247
boundary pcurves exactly equal to the full reference trace. The complete face then
matched ordered triangles and Float32 normals.

The remaining face-342 order difference came from edge 362. Reference
isoparametric curve test checks direct endpoint
equality and then tests each interior source point against the extracted iso
at its existing parameter (reversing with `t1 + t2 - parameter` when needed).
When those tests pass, the pcurve fit retains those parameters directly. JS
always reprojected them. Endpoint projection results now retain their direct
endpoint provenance, and the boundary-iso sampler follows the same reference
parameter-equivalence test before attempting continuation projection.

Validation:

- Complete default PDFN5x6 strict audit passes all six meshes, hierarchy,
  metadata, retained nodes, ordered triangles, and Float32 positions/normals:
  `/tmp/root-pdfn-reference-iso-parameters-strict.json`.
- Two new point evaluation regression groups cover polynomial/rational cubic curves, both
  extended endpoints, and three coordinate scales (12 cases). All 12 failed
  exact point comparison against the preceding frozen source and pass now.
- Four new boundary-iso groups cover both axes, both boundaries, reversed
  parameters, rational/polynomial supports, and three scales (48 cases).
  Collapsed endpoints exercise the reference reader's fallback beyond its earlier line fitting
  optimization. Every interpolated pcurve's poles match the reference oracle
  exactly; line cases retain reference type and evaluated UV checks.
- The focused oracle, boundary-iso and surface-pcurve diagnostics pass all
  12 test groups: `/tmp/root-reference-iso-and-d0-regressions.log`.
- Inch PDFN5x6 still has two ordered triangle differences and two Float32
  normal differences. Positions, retained counts and connectivity agree.
  Default strict success does not establish all-unit or all-intermediate
  parameter parity. Other face-342 pcurves still have binary64 residuals.

The source checkpoint `20261021-025934` (manifest SHA-256
`dc1da761b996cf8b9a9b13980b17fb3764d3df120dd5db623921a146fdd130a4`)
contains both fixes and their new tests. The required `npm run test:src`
is running against that immutable source. The previous checkpoint's full
`npm test` and complete-gallery strict run remain independent in-progress
checks. The source changed only in formatting after this checkpoint.

The earlier closed-extrusion allocation regression was also expanded to all
three units (24 generated cases) plus actual cloned mesh jobs in all three
units. Both groups pass in
`/tmp/root-closed-extrusion-all-units-and-cloned-jobs.log`.

### Extended adaptors and physical circular spherical seams

The remaining inch PDFN5x6 mismatch first diverged at face 5385, edge 1762.
Its extracted iso poles and source projection points agreed with reference, but
JS used local first derivative evaluation/local second derivative evaluation at the basis curve's natural endpoint after the adaptor
had been resolution-extended. Reference 3D curve evaluator evaluates that point
through its polynomial cache because it is now inside the adaptor interval.
Removing the natural-endpoint cache exclusion only when explicit adaptor
bounds are present aligns the first scalar Newton residual, derivative, step,
all interpolation samples, and all 25 projected pcurve poles exactly with
both isolated reference and full-shape traces. Complete PDFN5x6 strict rendering
now passes default, inch, and foot; the public all-unit regression passes.

The extended-adaptor regression includes degrees 2/3/5, rational and polynomial
curves, three coordinate scales, and both natural endpoints. First derivative and second derivative outputs
are compared exactly against the reference adaptor. The combined focused
projection/adaptor suite passes 30 groups in
`/tmp/root-reference-extended-adaptor-regressions.log`.

RVE-6.3-7.7's two spherical faces retained the same geometry but differed in
84/88 ordered triangles and Float32 normals. Their periodic sampler flattened
its classifier directly, omitting mesh repair's endpoint ownership and the
physical allocation of the generated seam edges. The circular path now shares
the existing reference-derived meridian construction with the closed spline path,
retains both seam occurrences and the separate degenerate bridge, heals the
classifier in reference order, and allocates stored edge polygons before Delaunay
insertion. This removes all triangle-order and normal differences.

The final default position residual was the generated pole. Face repair's
missing seam repair explicitly creates that vertex with surface point evaluation before
boundary construction approximates the 3D meridian. The shared constructor now retains that
transferred topological point instead of the approximate curve endpoint.
Retaining transferred circle and sphere XYZ before normal accumulation also
removes the remaining unit-conversion residuals. Complete RVE strict audits
pass default, inch, and foot, and the cloned-worker all-unit regression passes:
`/tmp/root-rve-transferred-sphere-{inch,foot}-strict.json` and
`/tmp/root-rve-cloned-all-units-reference-regression.log`.

Code-owned two-circle latitude caps expose further general behavior. For an
aligned seam, line intersection parameters averages the two V coordinates
when both neighboring endpoints lie on the cutting line within parameter tolerance.
The shared meridian now follows that condition, removing the synthetic default
normal residual. Shifted circular edges still need their reference periodic cut
and replacement allocation, and one generated inch case still differs in
retained nodes. These strict generated tests remain unresolved; neither the
public RVE pass nor the earlier spline tests establishes general circle parity.
The 24-case closed-spline strict matrix and reference tolerance oracle still pass
all five groups after the shared meridian and junction changes.

The broader spherical focused run passed 23/24 groups. Its failing unplaced
inch extrusion/sphere subset (8397/8486/8495) also fails against checkpoint
20261021-025934, before these changes; the baseline rerun is
`/tmp/root-spherical-subset-inch-pre-adaptor-check.log`. This is retained as an
independent open regression, not dismissed as a new seam fix regression.

Browser galleries completed again (68/68 PCB cards, 108/108 AP203 cards), with
all 34/54 face-comparison summaries reporting no face-level mismatch. Both
viewport screenshots were inspected:
`/tmp/comparison-pcb-reference-iso-d0-gallery.png` and
`/tmp/comparison-ap203-reference-iso-d0-gallery.png`. These browser loads precede the
latest extended-adaptor and physical circular seam changes. The stricter PCB
checkpoint 025934 audit completed 32/34, failing only RVE-6.3-7.7 and
WR-FPC0.5-24Z; the later RVE fixes have separate complete strict evidence.
The complete 024053 gallery audit finished 54/88; it precedes all fixes in
these two sections and is not current acceptance.

### Circular seam replacement and stored wire transforms

The code-owned two-circle cap matrix now passes all 12 strict comparisons:
positive/negative latitude, two placements, aligned/shifted circular trims,
and millimeter/inch/foot units. The aligned inch divergence was the iso-endpoint
projection's use of source XYZ scaled after evaluation. It now reads the position retained during transfer. Shifted circular trims receive shell assembly's actual
periodic cuts, copied complete pcurve basis and independently tessellated
replacement intervals; both cut endpoints retain the same surface-created vertex.

For the translated negative-latitude case the first remaining divergence was
before intersection: periodic wire shift correction joins both stored pcurves with
+2*pi, then centers them with -2*pi. Reference SHIFTED_PCURVE traces establish each
operation and the resulting coefficients. Their rounded result differs from
omitting the two transforms. The existing reference-derived wire-shift routine now
also accepts spherical domains and preserves transferred XYZ when cloning
samples. The circular seam path uses it before selecting and cutting the seam.
No output counts, fixture coordinates, or topology fingerprints select this rule.

Line/spline cuts now replay the reference implicit-line intersection branch for
polynomial splines with a strictly monotone U control coordinate. Other spline
structures and sampled near-null intervals retain the existing complete
intersection path. The implementation follows conic and parametric curve intersection's
C1 interval split, 2D intersection curve evaluator sample counts, function sample grid
endpoint arithmetic, scalar root search' repeated-add lattice and sampled-zero
pass, and 2D line's signed coefficients. The Brent/Newton bracket routine is
shared with the existing B-spline projection implementation. A reference sweep of
864 cases (degrees 1/2/3/5, interior knots, increasing/decreasing affine and
nonlinear U, three scales and three translations) matches root parameters
exactly. Focused periodic-cylinder, spline-projection, closed spherical spline,
wire-shift and public cloned-worker controls pass 63 tests.

The reference diagnostic accepts an arbitrary analytic circle and an optional
preceding parameter interval, preserving pcurve construction's ordinary endpoint
cache. It also optionally logs existing reference root iterations during 2D line
intersection. Neither diagnostic changes import/meshing behavior. Private build
20261021-035334 has WASM SHA-256
`144ce1f541ff8943cab0b4b7bd9a1d39556df6be1ce8c560d19b089275a10511`;
release/dist artifacts were not replaced. Diagnostic valid/invalid-input controls
pass four groups. Evidence logs:
`/tmp/root-generated-circle-complete-reference-line-regressions.log`,
`/tmp/root-monotone-line-reference-regressions.log`,
`/tmp/root-periodic-wire-shifts-reference-controls.log`, and
`/tmp/root-reference-circle-projection-diagnostic-controls.log`.

Checkpoint 20261021-032659's complete default strict gallery finished 56/88
(33/34 PCB, 23/54 AP203). Its remaining PCB failure has matching node counts,
connectivity, triangle order and Float32 normals, with near-zero XYZ residuals
in two placed meshes. This checkpoint predates the circular cut/wire fixes
above; it is a baseline, not final acceptance. Required full suites continue
against their recorded frozen checkpoints.

### Export positions from the stored triangulation

The remaining strict PCB failure was the serializer bypassing face mesh attachment's
stored nodes for positions while already using them for normal accumulation.
Reference source (face mesh attachment and face vertex export)
and TraceTriangulationLocation establish the complete sequence: register in the
first meshing owner's location, apply its inverse for storage, then apply the
export occurrence. A selected planar node stored at Z=0.05000000000000001
instead of its source Z=0.05 reproduces the exact public residual. The serializer
now exports the same stored nodes from which it computes normals.

The complete WR-FPC0.5-24Z strict import passes default, inch and foot; generated
repeated-instance cases and PDFN/RVE/spherical-circle focused controls pass.
The reference diagnostic now also returns exported points. The new 18-case
serializer regression passes and fails against frozen pre-fix serializer
035743, independently of the gallery model. The original 54-case stored-node
and normal oracle also passes. Evidence:
`/tmp/root-wrfpc-stored-position-{current,inch,foot}-strict.json`,
`/tmp/root-stored-export-reference-diagnostic-controls.log`,
`/tmp/root-stored-export-before-fix-oracle.log`, and
`/tmp/root-stored-position-shared-cloned-controls.log`.
Private diagnostic build 20261021-040301 WASM SHA-256 is
`dd4004134827b70caa6501a0db42e6b8ab672cf43f56aed43668b81357f571bf`.
The full PCB rerun and the full suites remain in progress. AP203 still has strict
ordered-triangle and near-zero rendered-attribute differences; matching geometry
counts and the tolerant browser summary do not establish strict parity.

### Shared periodic cut vertices and transferred analytic samples

The complete PCB strict audit finished 34/34 after the stored-position fix
(`/tmp/root-pcb-stored-position-strict.json`). The subsequent AP203 investigation
found a first divergence in two circular seam-created vertices, not in triangle
connectivity. A point-filtered reference COMPOSE_CUT_VERTEX diagnostic records
shell assembly's original stored UV and surface point before edge range copy or pcurve
translation. Its cylindrical cut uses U=0; its conical predecessor uses U=2*pi.
Later owners must reuse those physical vertices rather than reevaluate their own
translated pcurves or infer a branch from projected XYZ.

The circular shared-cut resolver now reads both cylindrical and conical stored
pcurves after their reference wire-repair lifecycle. Generated periodic frontiers
reuse the first owner's shared endpoint. Unit controls then isolated two further
rounding stages: curve sampling evaluates transferred circle geometry, and conical range subdivision
evaluates reference slant-distance UV on the transferred cone. All 85 tested interior
circular polygon samples and all 12 cone lattice nodes from the selected foot/inch
traces match those evaluations exactly; multiplying source-evaluated XYZ afterward
does not. Circular sampling, amplified cone seams and cone interior samples now
retain transferred XYZ through normal accumulation and serialization.

The full 4pinplug strict comparison passes millimeter, inch and foot, also through
cloned input/output workers. The generated circular point evaluation oracle covers two frames,
two radii, three scales and three parameter ranges, comparing every interior
retained point and every parameter exactly with reference curve sampling. Thirteen diagnostic
groups pass, and 58 focused periodic-cylinder, compound-wire, singular-cone and
Shared-torus tests pass before the final combined rerun. Evidence:
`/tmp/root-4pinplug-compose-cut-trace.log`,
`/tmp/root-4pinplug-shared-cut-strict.json`,
`/tmp/root-4pinplug-transferred-circles-inch-strict.json`,
`/tmp/root-4pinplug-transferred-cone-foot-strict.json`,
`/tmp/root-periodic-cut-working-cloned-controls.log`, and
`/tmp/root-transferred-geometry-reference-diagnostic-controls.log`.

Private reference build 20261021-042058 includes optional circular frames and point evaluation
walk points, plus the filtered shell assembly cut diagnostic. WASM SHA-256:
`cb1a6fe75d1da0869bfb7f7a967872277ed7524cde08a855dda95483b6cd233e`.
The full 041121 strict gallery is still running and predates these shared-cut and
transferred circle/cone changes; required suites likewise retain their frozen
source/reference checkpoints. These passing scopes do not establish all-AP203 or
all-parameter parity.

### Transferred toroidal interior point evaluation

The same first-divergence check on hose-fitting's two toroidal faces found
reference interior nodes 96/97 with matching UVs and different XYZ low bits.
The transferred torus evaluation exactly matches both reference points;
source evaluation followed by the document's 25.4 transfer scale does not.
A shared toroidal polygon constructor now evaluates every interior node on
transferred origin/radii while retaining the physical frontier polygons.
Reference stored-pcurve, natural full-torus, separate-meridian and ordinary
toroidal-polygon paths use that constructor. No model identifier or numerical
output target selects the change.

The complete hose-fitting strict comparison passes default, inch and foot:
`/tmp/root-hose-fitting-transferred-torus{-inch,-foot,}-strict.json`.
The related generated/placed/full/mixed torus checks are running. The 042338
full suites and strict gallery predate this toroidal change; the 041121 gallery
also predates the shared-cut and circle/cone fixes. Neither is current final
acceptance. The later angle1 strict control passes after the cone changes.

### Generated latitude seams retain topological endpoint vertices

The remaining chair strict residual was a generated latitude seam's 3D
approximation endpoint, not a torus point evaluation arithmetic mismatch. The original
meridian vertex is exactly (24,8,0); the approximating latitude curve evaluates
its endpoint at (24,8.000000000000028,7.105427357601002e-14). Reference face traces
retain the original vertex at both registered seam occurrences. Shell assembly
connects the generated seam to the existing meridian vertices, and
3D edge sampling writes vertex position at its first/last nodes.
The latitude-seam constructor now copies the adjacent oriented meridian's
physical endpoint at each end, preserving its transferred coordinate provenance.

Complete chair strict comparisons pass default, inch and foot. The earlier
Transferred-torus integration run passed 22 tests across circular, placed,
generated-seam, natural full-torus, mixed stored-pcurve and shared-meridian paths;
the seam-endpoint follow-up controls are running. The full cloned-worker
regression now includes chair alongside 4pinplug and hose-fitting. Separate
current default strict controls also pass boeing_part_simple, boeing_part,
clevis23, mycami2, socket and vs_training; daratech remains unresolved. Evidence:
`/tmp/root-chair-small-torus-source-stage.json`,
`/tmp/root-chair-small-torus-reference-trace.json`,
`/tmp/root-chair-topological-seam{-inch,-foot,}-strict.json`,
`/tmp/root-transferred-torus-rendering-controls.log`, and
`/tmp/root-analytic-transferred-fast-controls.log`.

### Seam refinement evaluates the shared 3D generatrix

The team conical face retained matching UVs, counts and triangles but its two
seam occurrences had different tiny Z residuals. Reference topology identifies a
single degree-one 3D B-spline shared by both pcurves. Its two poles match
the trimmed constant-U generator of the cone conversion, while reference edge subdivision
inserts points using that stored curve point evaluation, not surface point evaluation at each pcurve.
The conical seam now carries that reference-derived generatrix and its amplifier
uses the shared curve. Both translated occurrences therefore retain the same
3D samples and the reference cached degree-one arithmetic.

The complete team strict comparison passes default, inch and foot:
`/tmp/root-team-stored-seam-curve{-inch,-foot,}-strict.json`.
The 24-test periodic/conical integration check passes, and the cloned-worker
matrix now includes team. A new diagnostic exposes arbitrary analytic constant-U isoline
conversion through geometry conversion and adaptor point evaluation, allowing degree, poles and
cached-point comparisons across varied frames/scales/angles. Its first run
correctly exposed the diagnostic's older rejection of valid negative cone
angles; that diagnostic validation is being aligned with conical surface's
constructor before completing the oracle matrix. No import algorithm changes
were made in the compiled comparison build.

The conical stored-curve oracle now passes all 54 frame/scale/angle/isoline
combinations, plus a zero-radius negative-angle reference and invalid-input
controls. The earlier negative-angle diagnostic limitation is fixed according
to the reference conical surface constructor, including its zero-radius allowance.
All twelve analytic/circular/stored-position diagnostic groups pass:
`/tmp/root-analytic-stored-curve-diagnostic-controls.log`.
Four complete cloned-worker model comparisons (4pinplug, hose-fitting, chair,
team) pass in all three units:
`/tmp/root-all-periodic-working-cloned-controls.log`.
The shared toroidal seam follow-up passed all eleven tests:
`/tmp/root-topological-torus-seam-controls.log`.

The private diagnostic build 20261021-044525 has WASM SHA-256
`adcdceb51095fe749e101fae29a5504e15581c1862a56cff26b763e7689e65f5`.
The complete 041121 strict gallery finished 57/88 and predates all transferred
periodic circle/cone/torus fixes. Checkpoint 042338 remains in progress and
predates the toroidal and stored-generatrix fixes. Its results must not be
presented as the final current gallery. The required full suites likewise
remain tied to their frozen checkpoints. An older 003351 src suite completed
2844 tests: 2799 passed, 29 failed, 11 skipped; it is a historical regression
baseline rather than a current result.


### 2026-10-21: copied endpoint vertices and uncut incident edge ranges

The next first divergence in `bracket1-part.stp` was an uncut line's upper
parameter, not the original STEP projector or the planar circle coefficients.
Point-selected reference traces show curve projection solver returning
`-4.3301270189221901` on both implementations. The later reference edge range copy
operation stores `-4.330127018922191`. Wire splitting along a line
protects both original endpoint vertices before its first circular split.
Topology replacement then rebuilds incident edges when applying those
vertex replacements and calls edge range copy, including on geometrically uncut
lines. Its full-interval calculation `first + 1 * (last - first)` is observable.

Circular cut discovery now runs independently of tessellation allocation. The
shared topology stage finds the protected original vertices and copies the
ranges of incident uncut edges using the existing reference-derived range helper.
No model identifiers, prescribed counts, coordinates or output ordering rules
select the behavior. Exact working-unit ranges survive worker cloning alongside
the document-unit interval: dividing and rescaling the copied endpoint otherwise
loses an ULP in inch/foot controls.

The whole bracket model passes strict public-dist comparison in millimeters,
inches and feet, including ordered connectivity and rendering attributes. New
Transfer-oracle tests retain only a periodic owner and adjoining plane, permute
and translate their geometry across three frames, and compare every retained
line interval to reference in all three units after worker serialization. All nine
cases pass; the pre-change 044647 source fails the same oracle. Ten combined
periodic/closed-circle/incident-range test groups pass, including full-model
cloned-worker imports for five models in all three units.

The opt-in reference edge range copy diagnostic now prints source/target edge and vertex
identities. Private reference build 050231 has WASM SHA-256
`8de16fb864b59097a4cff7101d24723ab8fca06af1ef02ae95b732ae22ab04ad`.
No public reference importer algorithm or distributed artifact was changed.
Checkpoint 050842 manifest is
`82d6f1cd8c9b78e8044f27528eb76eebfb2000ad0ba9a62888adf0e1e6f61974`.

Older overlapping validation processes on superseded frozen checkpoints were
stopped to release CPU; this is not a passing suite result. Their exact process
IDs and reason are recorded in `/tmp/root-superseded-validation-stopped.json`.
The 042338 strict audit completed 66/88, before the torus, stored-generatrix and
incident-range fixes. The 044647 audit and full suites predate incident ranges.
The browser AP203 gallery completed 108/108 ready with all 54 tolerant summaries
clean on its pre-incident-range reload; that does not prove strict parity. The
PCB gallery was refreshed with the latest source and still needs completion.

### 2026-10-21: reference cylinder point evaluation arithmetic and generated seam normals

`daratech.stp`'s remaining default-unit strict mismatch originates in the physical
cut vertex shared by a plane and cylinder, not in normal accumulation. Reference
cylinder point evaluation computes radius-times-cosine/sine coefficients first, then
sums X, Y, axial and origin terms in that order. The previous generic evaluator
combined the radial unit vector before scaling and grouped translation first.
At the traced seam UV `[2*pi,29.25000019305009]`, that produced Y
`1.4260929479270408` instead of reference `1.4260929479270406`; three retained copies
of the shared vertex changed the neighboring near-zero normal components.

The cylinder evaluator now follows the reference arithmetic directly. The private
analytic diagnostic supports cylinders and optional explicit finite UV arrays
for direct surface point evaluation. Its radius-zero acceptance matches the reference
cylinder constructor. Across three frames, three unit scales, four radii and
two translations, all 1296 generated point evaluation points match reference exactly; malformed
and nonfinite UV inputs are rejected. Eight direct diagnostic groups pass; the
prior source fails the oblique-frame oracle. Sixteen existing integration groups
and the new whole-model cloned-worker strict test pass.

The complete model now passes strict comparison in millimeters and feet. Inch
still differs on independent planar faces 2791, 3552 and 3666, including ten
triangle-order differences; no all-unit parity is claimed. The first cylinder
vertex divergence was fixed without changing the normal comparison tolerance.

Private reference build 051905 WASM SHA-256 is
`8253d38d7696b07353ed805b4f1af8bec3a23b377ed5f222280f7ac9499104bd`.
Frozen current-source checkpoint 052034 manifest is
`657a16f2bea67ecd86b18adfc114fa35777018a1e395ff549929587aea2afbc3`.
Both required full test commands run against that snapshot with explicit
`CAD_TEST_CONCURRENCY=2`; earlier default-concurrency runs were stopped after
launching too many workers and are incomplete. The strict full gallery also
runs against this frozen source. Intermediate 044647 and incident-range gallery
reports predate this cylinder evaluator fix and remain baseline evidence only.

### 2026-10-21: cylinder classifier clones retain transferred curve coordinates

The remaining default-unit normal divergence in `53711_74563f01_na.stp` starts
at face 324's classifier copy. Its circle polygons already retain exact reference
working XYZ; the analytic-wire frontier preserves those values. However,
`cloneClassifierSample` and `unwrapCylinderClassifierLoop` copied only
source-coordinate arrays, dropping the transferred-coordinate provenance.
Serialization then multiplied rounded source samples by 25.4, changing dozens
of frontier components and the near-zero area normals.

Both classifier clone operations now use the shared coordinate-preserving copy
helper. This retains unchanged reference XYZ without altering UVs, connectivity or
node counts. Stage captures `/tmp/root-53711-working-stages.json` and the after
capture establish where provenance was lost. The complete public-dist strict
comparison now passes in millimeters, inches and feet, including both cloned
worker boundaries. The previous 052034 source fails the same whole-model oracle.
The required full suites still running against 052034 predate this clone fix;
focused current-source checks cover the replacement before the final full rerun.

The 044647 complete strict audit finished 69/88, before incident copied ranges,
cylinder point evaluation and classifier provenance fixes. It is a verified baseline, not a
current-source acceptance result. Both browser galleries have completed their
pre-point evaluation reloads with all tolerant summaries clean: PCB 68/68 cards and 34/34
summaries; AP203 108/108 cards and 54/54 summaries. Screenshots were captured and
inspected for PCB; the latest AP203 capture remains to inspect.

### 2026-10-21: rejected conical endpoint chords and physical split wire ordering

The next original mismatch was six ordered triangles on `unterlaf.stp` face
1446. Reference diagnostics located the earlier U-range divergence at the final
pole of projected B-spline 1323. Its reference line fitting pass rejects the straight
chord but retains the four repaired projection probes. The pcurve fit reuses the
first/last probes, canonicalizes the first uncached U, unwraps the subsequent
walk using periodic parameter wrapping's local interval, and centers the complete range.
Reprojecting both endpoints independently skips that operation sequence. The
shared predecessor projection cache also needs conical owners, including the
accepted circular chord projected before the B-spline.

The endpoint-chord helper now returns retained probes even after rejection.
Conical interpolation follows the reference canonicalization/unwrap/center sequence
and participates in the existing predecessor-cache graph. A small existing
periodic UV helper was extracted without behavioral changes to keep the main
interpolation module below 1000 lines. Diagnostic artifacts beginning
`/tmp/root-unterlaf-cone-circle-` retain the reference projection, period-walk and
stored-pole evidence. The original face's range U, delta U, frontier allocation,
interior nodes and all thirteen triangles now match reference exactly.

The remaining allocation discrepancy came from merging distinct shell assembly
replacement edges into a single sorted polygon. Analytic wire replay now keeps
the sampler's retained physical index ranges and expands them before wire order,
mesh repair and frontier allocation. Each child keeps its own endpoints and
curve direction. Wire splitting along a line's source occurrence order precedes the enclosing
wire reversal; omitting that first direction composition caused two ordering
regressions on face 2980, also resolved by applying the reference sequence. There
are no prescribed node/triangle counts or triangle sorting changes.

The whole model passes strict public-dist comparison in millimeters, inches and
feet. The cloned-worker whole-model oracle also exercises the same three units;
its pre-change 052636 source remains available as a failing control. Existing
varied conical projection controls passed 36 tests, and the preceding combined
wire/periodic controls passed 11 test groups. Final combined cone controls and
the new complete frozen strict gallery are still running. The complete 052034
strict audit finished 71/88; it predates classifier provenance and these conical
projection/physical-wire changes, and is a baseline only.

### 2026-10-21: STEP trimmed B-splines clamp to their natural basis interval

`filler.stp`'s initial frontier and pre-control triangles already match reference.
The first differing refinement UV comes from shared B-spline 639's projected
pcurve. Its STEP TRIMMED_CURVE requests upper parameter `0.421761097306852`,
just beyond the basis's final knot `0.421761097289811`. Reference
trimmed curve construction clamps each select to lower parameter bound/upper parameter bound
for every nonperiodic basis before constructing the trimmed curve. JS previously
retained the requested out-of-domain value. That changed the final two sampled
parameters and the interpolation lattice, causing 45 triangle-order differences
on each of two faces and a one-float-ULP shading difference.

The trimmed-descriptor rule now clamps nonperiodic B-spline intervals to the
actual basis domain. The complete existing trim helpers were extracted from the
large analytic core into a dedicated module; unrelated trim behavior is retained.
No threshold was fitted to this source. Current full strict comparisons and
cloned-worker imports pass for the whole filler model in millimeters, inches and
feet, including triangle order and shading.

A new code-owned planar fixture exercises polynomial/rational bounded splines of
degrees 2, 3 and 5. Numeric trim selects extend just outside the domain, well
outside the domain, or exactly cover it. All 54 geometry/unit cases compare
transferred domains against reference topology and complete output against the
public dist oracle. All six test groups pass; the prior 054801 source fails the
same tests. Twenty-seven existing trimmed-adaptor, projection and working-unit
controls also pass. The private reference ReadStepFile API exports float arrays,
so these tests deliberately use the unchanged public dist export for complete
binary64 output comparisons and the private reference API only for diagnostic
transfer parameters.

Diagnostic artifacts `/tmp/root-filler-reference-control-stage.json`,
`/tmp/root-filler-source-stage.json` and
`/tmp/root-filler-edge-first-divergence.json` preserve the boundary, interpolation,
pre-control and first refinement divergence. The required full suites running
against 052034 predate this fix. The complete 054801 strict gallery also predates
this trimmed-domain change and must be treated as an intermediate baseline.

### 2026-10-21: periodic ellipse topology vertices and direct cut evaluation

The first default `mohne` divergence was in the XYZ of existing ellipse endpoints,
not its triangle graph. 3D edge sampling replaces the tessellator
endpoints with vertex position of the physical edge vertices. The ellipse-chain
builder instead reevaluated these original vertices on the analytic curve.
Retaining the original topology endpoints removes this divergence universally,
including reversed occurrences and children donated by earlier owners.

The remaining generated shared vertex was traced to
wire splitting along a line: it evaluates the 2D pcurve directly at the current parameter,
then lifts that UV with the composite surface evaluator. At parameter 5.8195376981787392 the reference
V is -24.138296016302476; the JS adaptor polynomial cache returned
-24.138296016302473. Using the existing direct reference spline evaluator for this
healing stage produces the exact reference UV and XYZ. Retain the working XYZ with
the cut so later output-unit conversions do not repeat divide/multiply rounding.
This does not change the adaptor evaluation used by the later meshing stage.

The complete default `mohne` strict audit now passes. The four affected faces
also pass strict rendering in millimeter, inch and foot through cloned workers.
The complete inch and foot imports retain independent normal discrepancies on
other faces; those are not declared fixed. Four generated ellipse-rail groups
exercise two tilts, two coordinate permutations and three units (12 exact reference
shared-cut checks), retaining original topology endpoint identity as well.
All seven new test groups pass; all seven fail against frozen production 060329.
Artifacts: `/tmp/root-mohne-cut-reference.log`,
`/tmp/root-mohne-TRACE_CAD_PERIODIC_CYLINDER_FRONTIER.json`,
`/tmp/root-mohne-direct-cut-millimeter-strict.json`, and
`/tmp/root-periodic-ellipse-vertex-reference-controls.log`.

The completed pre-trim 054801 full gallery is 73/88 strict. The 060329 full gallery
includes the trim-domain fix but predates this ellipse correction and is still
running. Both browser galleries finished all cards (34/34 PCB and 54/54 AP203
with no tolerant face mismatches) before being refreshed again with this change.
The required full suites still run the older 052034 frozen source; they cannot
serve as final validation of these later changes.

### 2026-10-21: physical seam pcurve allocation follows the mesh visitor

The first retained-node identity divergence on the circular conical faces of
`clevis21` was the two sides of a shared seam: reference allocated the U=0 bottom
and amplified nodes before U=2*pi, while JS allocated U=2*pi first. All UV values,
range-splitter bounds, scale deltas, and generated interior lattice values matched.
The old `seamRepresentationOrder` forced upper-U-first independently of the wire.

Reference wire registration appends each pcurve as it traverses the
repaired wire; mesh initialization consumes that stored
pcurve list at the physical edge's first occurrence. Remove the fixed seam-side
sort and retain the repaired wire order. This changes allocation and triangle
history through the normal algorithm; no final graph or triangle order is patched.
Both full `clevis21` and `clevis22` imports now pass strict rendering in millimeter,
inch and foot. The default `team`, `unterlaf`, `4pinplug` and `mohne` controls pass.

Extend the code-owned conical latitude fixture with independent face orientation,
rail phase and bound order. Sixteen generated groups cover lower/upper bound first,
two radii (including a nearly degenerate lower circle), both face orientations,
both coordinate permutations, and three units: 48 strict reference comparisons pass.
Against production frozen at 061424, the eight upper-bound-first groups fail and
the eight lower-bound-first controls pass. The public cloned-worker regression
now also includes both clevis models. The separate existing cone/apex/meridian
control run completed with 176 tests passing and zero failures.

Diagnostic artifacts: `/tmp/root-clevis21-reference-stage.json`,
`/tmp/root-clevis21-source-working-boundary.json`,
`/tmp/root-reference-seam-visitor-order-controls.log`,
`/tmp/root-reference-seam-visitor-unit-controls.log`, and
`/tmp/root-reference-seam-order-varied-current.log`.

### 2026-10-21: curve-bounded cylinders use reference physical frontier allocation

Reference curve-bounded surface transfer creates a regular face and adds
translated composite wires; meshing then uses the normal shape traversal and
mesh generation. The separate JS cylinder path instead built holed triangulations
from classifier-loop node order, and single wires rebuilt a classifier-ordered
base before remapping it to physical nodes. On `gear` face 566, the first old JS
node was the top-right arc endpoint, while the reference reader's first node was the mid-right
line endpoint. Range bounds, scale deltas and sorted insertion coordinates already
matched. The existing general cylinder frontier produces the reference reader's physical node
order directly. Use that path for both single and holed curve-bounded cylinders,
removing both duplicated classifier-based routines. This resolves all 52 default
triangle-order differences and the associated float shading discrepancy.

The remaining foot-unit vertex was already correct inside the composite
edge construction/wire connectivity repair stage. Converting that working point to source units and
multiplying back during export changed one coordinate. Retain the authoritative
working XYZ on composite vertices, serialize their source/working pairs on edge
occurrences, and restore unchanged pairs after worker cloning. Circular polygon
retention must preserve an existing authoritative endpoint rather than overwrite
it with a source-unit multiplication. The reference topology diagnostic confirms
these retained coordinates, including shared line/circle junctions.

Full `gear` imports now pass strict rendering in millimeter, inch and foot through
both cloned worker boundaries. Eight generated cylinder groups exercise forward
and reversed composite wires, two coordinate permutations, single and holed
trims, and three units (24 strict comparisons). Together with the public model,
existing analytic strip/angular-unit tests and transferred-circle controls, all
19 groups pass. Against frozen production 061906, nine of the eleven new groups
fail and two remain passing controls. No fixture geometry or output counts select
production behavior. Diagnostic artifacts include `/tmp/root-gear-reference-stage.json`,
`/tmp/root-gear-first-face-samples.json`, `/tmp/root-gear-first-face-holed.json`,
`/tmp/root-gear-756-reference-stage.json`, `/tmp/root-gear-foot-reference-stage.json`, and
`/tmp/root-gear-preserved-composite-worker-reference-controls.log`.

The pre-ellipse/seam full 060329 strict gallery completed at 74/88. The 061906
full strict gallery includes ellipse and seam-order fixes, but predates this
composite-frontier change. It remains an intermediate baseline. The older
052034 src full suite is being replaced with the latest frozen source run;
its partial output and the still-running 052034 consolidated suite are not final
validation of subsequent changes.

### 2026-10-21: conical seam curve construction in 3D retains pcurve reassignment history

After fixing seam allocation, the four remaining default `monster4` cone faces
had exact triangle order and float normals, but generated seam XYZ omitted reference
sin(2*pi) residuals. Reference topology showed a degree-one stored meridian built
at U=2*pi; JS had always built it at the lower periodic boundary U=0.

A proposed orientation-only selector passed `monster4` but regressed `team` and
`unterlaf`, so it was rejected and removed. Extend the existing opt-in
COMPOSE_LINE_PCURVE diagnostic with edge/face identities and the first indexed
stored pcurve, its surface type, and the current face's surface type. This is
metadata only; reference import and meshing algorithms are unchanged.

The new reference traces identify the first divergence precisely. During
wire assignment to surface patches, pcurve reassignment moves
the first encountered seam pcurve to the rectangular trimmed patch, leaving its
companion on the original conical surface. 3D curve reconstruction selects indexed
pcurve 1, which is that remaining original-surface representation. The second
occurrence is transferred afterward and retains the existing 3D curve.
On `monster4`, the first dispatch occurrence is U=0 and the remaining pcurve is
U=2*pi. On `team`, the first dispatch occurrence is U=2*pi and the remaining
pcurve is U=0. The trace explicitly reports conical surface for that first
stored representation while the dispatch face is rectangularly trimmed surface.

Build each physical conical seam's working 3D curve from the companion of its first
collected dispatch occurrence, after periodic wire shift correction but before patch translation.
Later mesh visitor ordering and face orientation do not select the stored 3D curve.
This reproduces reference transfer history without fitting model geometry or selecting
an angle from a sample identifier. Full `monster4` strict imports pass in all three
units. Default `team`, both clevis models and `unterlaf` also pass, and the first
28 varied conical/working-unit controls pass. New generated cones centered at the
origin expose the near-zero GPU-coordinate differences; eight of their sixteen
groups fail against 062942, and the public cloned `monster4` regression fails too.
The source 062942 full suite predates this construction-history change.

Artifacts: `/tmp/root-monster4-reference-seam-construction.log`,
`/tmp/root-team-reference-seam-construction.log`,
`/tmp/root-monster4-source-seam-construction.log`,
`/tmp/root-team-source-seam-construction.log`,
`/tmp/root-reference-stored-seam-meridian-controls.log`,
`/tmp/root-reference-stored-seam-meridian-unit-controls.log`, and
`/tmp/root-seam-construction-before-fix-reference-controls.log`.
Private diagnostic module: `/private/tmp/comparison-reference-control-filter-20261021-063641/comparison-loader.js`;
WASM SHA-256 `f7daa3442fb23d4af5ef1537f1d2bf92184232e80a78c8fc77565368da6d9d4a`.

The completed 061906 full strict gallery is 77/88, before the composite-cylinder
and stored-meridian changes. All 34 PCB models passed. Those two subsequent fixes
have selected-model strict evidence but require another complete gallery run.

### 2026-10-21: Child storage and edge traversal order during topology replacement

The next first divergence on `2827056` and `1797609in` was retained boundary-node
allocation, before Delaunay. Their neighboring cylindrical owners had already
split shared circular edges into physical intervals. Reference starts the following
cone with the [2*pi,3*pi] child; JS started with [pi,2*pi]. The reference range-splitter
metric matched already. The changed frontier history then changed ordered
triangles and, where surface nodes were inserted, float area-normal accumulation.

Read wire splitting's replacement construction,
replacement lookup, topology replacement, and
wire initialization. The replacing wire records children in the original
edge's forward storage order. Topology replacement composes an occurrence orientation by
reversing the container, retaining its stored child sequence. Ordered wire data separately
prepends edges when loading a reversed containing wire. JS incorrectly reversed
the expanded child array for the parent edge, then reversed the containing wire
again. Remove that parent-based array reversal from periodic curve-chain
expansion and its stored-pcurve owner context. Per-child parameter traversal and
the containing wire reversal remain independent, following reference behavior.
The rule applies to circular, elliptical and B-spline physical replacements.

Extend the opt-in reference composition trace to record a replaced edge's orientation
and its exact replacement wire. For the observed shared circle it records a
REVERSED edge, an ascending stored interval sequence, and reversed child
orientations before context normalization. The later mesh visitor trace shows
the resulting child order on the next face. No production behavior is selected
by these diagnostic identities or numeric sample intervals.

Whole `2827056` strict imports pass in millimeter, inch and foot. Whole
`1797609in` passes at default settings, and every affected conical face passes
strictly in all three units. Its independent inch failures remain on plane faces
10 and 41 (57 ordered triangles); cylinder face 61 has tiny nonzero normal
components differing in inch and foot. These are not declared fixed. Forty-eight
existing varied periodic/conical/ellipse controls pass. New reversed shared-edge
fixtures vary face orientation and coordinate permutation across all three units.

A broader exploratory 24-case cylinder/cone fixture matrix improves from 10 to
22 strict passes. The same two forward-shared-edge cases fail before and after
this change: forward cone face, unrotated millimeter and rotated inch. They are
additional existing issues to investigate, not accepted parity. The focused new
Reversed-shared-edge tests contain all twelve combinations in their stated scope.
Artifacts: `/tmp/root-2827056-reference-seam-construction.log`,
`/tmp/root-2827056-reference-matched-wires.json`,
`/tmp/root-2827056-source-boundary.json`, `/tmp/root-1797609-source-boundary.json`,
`/tmp/root-reference-replacement-child-order-controls.log`,
`/tmp/root-reference-replacement-child-order-unit-controls.log`, and
`/tmp/root-shared-circle-reference-replacement-fixtures-before-064033.log`.
Reference diagnostic module 064725 has WASM SHA-256
`b873b8c0e557bb710cdf871e125054174e3c1dd428e58b930257695f19dda29b`.

The 45 stored-construction focused tests completed with zero failures. The full
064033 strict gallery and consolidated suite, and the 062942 src suite,
remain running intermediate checkpoints and predate this child-order change.
Both superseded 052034 full suites were stopped with their partial logs preserved;
neither is a completed pass.

### Missing-seam projection cache continuity (2026-10-21, 07:07)

Projected line construction tests both endpoint probes
against the previous projection cache. A last-endpoint hit sets the saved
periodic representative even when the cache-hit flag remains false (that flag is
set only for the first endpoint). Seam correction then places the
first endpoint relative to that saved representative before constructing the
stored line. Periodic wire shift correction translates its coefficients afterward. Missing-seam
selection must consume that same stored line and projection history.

The missing-seam replay previously supplied cache seeds for ellipses but omitted
them for straight and circular generated pcurves. It now resolves the same
predecessor graph as the ordinary periodic wire sampler, supplies those seeds,
and registers the repaired endpoint probes before any coefficient translations.
The first observed divergence was a circular edge whose first U changed by one
period; equivalent endpoint geometry hid the later coefficient rounding error.
Source line origins, repaired probes, and the selected seam now match reference.
Whole `1797609in` rendering passes in millimeters and feet. Its cylinder face also
passes inches; the two independent inch planar triangulation differences remain.
All 52 focused periodic-cache, shared-circle, conical seam allocation/construction,
and worker-clone controls passed. The regression now includes the affected
cylinder and checks whole output in feet. Reference/source traces and strict reports:
`/tmp/root-1797609-foot-chord-reference-selected.log`,
`/tmp/root-1797609-foot-seeded-source.log`,
`/tmp/root-1797609-foot-seeded-strict.json`, and
`/tmp/root-missing-seam-cache-reference-controls.log`.

The preceding frozen 064033 full strict gallery completed at **79/88**. It
predates the replacement-child storage fix. A fresh full strict gallery uses
snapshot 070713, including that fix and this cache continuity change. Full suites
062942 (src) and 064033 (consolidated) remain intermediate validation; their
results cannot establish acceptance for the current snapshot. Other VRML work
has meanwhile committed earlier checkout changes; keep its edits and test runs
separate from this parity investigation.

### Reference power, periodic ellipse ranges, and transferred support boxes (2026-10-21)

The default strict `nasty_cheese` difference started before tessellation. Its
ellipse transfer coefficients matched reference exactly, but the positive Cardano
power differed by one ULP: reference `pow(5.616105646699184, 1/3)` returned
`1.7775087869122441`, while the host JS runtime returned `1.7775087869122443`.
That changed a quartic root, a retained ellipse endpoint parameter, one polygon
point, and the float triangle normals. That revision used a table-based non-FMA power approximation.
The current [numerical routines](../source-layout.md#numerical-methods)
instead use a fixed-point logarithm and locally generated exponential factors.
`TracePowerEvaluation` exposes the actual linked reference power implementation.
All 7,200 generated reduction/range comparisons and 77 finite exceptional/sign
cases match it exactly. Together with ellipse projection controls, 16 tests pass.
The first divergence is recorded in `/tmp/root-nasty-ellipse-cardano-stages.log`;
`/tmp/root-reference-power-runtime-controls.log` contains the completed tests.

A separate remaining cylinder difference came from edge range copy:
periodic 3D curve segments at or beyond the natural upper parameter are shifted back
into the natural interval. Edge range alignment segments the nonperiodic pcurve
and reparameterizes its knots to the copied 3D curve interval. The replay now keeps
that physical range and independently preserves replacement storage order. It
also retains ellipse point evaluation in transferred working coordinates, including shared
cut-vertex copies. On the observed cylinder, all registered XYZ and copied knot
values now equal reference. Reference poles retain a few residual differences which
remain a separate internal arithmetic investigation; do not claim complete
binary64 pcurve equality from matching rendering.

Code-owned tilted-cylinder fixtures now support an independent ellipse-plane
phase. Twelve phase/frame/vertex combinations, in three output units, retain
exact reference physical polygon parameters and interior working XYZ. All 12 test
groups pass; all 12 fail against source snapshot 070713. The explicit physical
absolute deflection keeps this check independent of support-box estimation.
Artifacts: `/tmp/root-copied-ellipse-generated-working-unit-controls.log` and
`/tmp/root-copied-ellipse-generated-before-fix-controls.log`. Earlier scratch
probes which omitted `includeSingleClosedRail` or used a frozen old fixture
helper were uninformative controls, not before-fix regression proof.

The remaining foot-unit planar difference started in the working mesh budget:
source `0.00013123379580052546`, reference `0.00013123379580052543`. All first and second derivatives inputs
and curvature magnitudes agreed; the budget changed the very first step.
Working support bounds had no ellipse-cylinder branch, forcing a source-unit
box/scale fallback. Projected ellipse pole hulls now have working-coordinate
support. Reference planar B-spline bounds calculation first segments copied intervals
before unioning poles, so missing-seam faces must bound those physical pieces,
not their original unsplit control hull. The complete face context supplies the
same seam, retained pieces and one-period cylinder support. Twelve generated
frame/unit budget comparisons now match reference exactly, including the tighter
post-split pole hull. The initial unsplit-hull proposal failed all four generated
test groups and was superseded. Broad bound controls and the whole-file unit
regression remain running. Default whole-file strict rendering passes; the
first working-ellipse bounds stage also made the whole foot output pass. Inch
still had a tiny planar shading difference at that intermediate stage.

The complete 070713 gallery finished **81/88**, with every PCB model passing.
It predates the power, copied-range and ellipse-bound changes. Remaining default
models in that report are jack_in_the_box, moon_buggy_asm, moon_buggy,
nasty_cheese, rear, socks and turbine. Default nasty_cheese now passes separately.
Snapshot 074745 (manifest SHA-256
`69325445c53dc88f4ddff41e7df7cb5e83941260377d78c9af911a64c2c343dd`)
is undergoing a fresh complete strict gallery audit. The broader generated
closed-ellipse matrix also exposes existing triangle-history differences in all
36 selected cases before and after the changes; this is additional open work,
not accepted full-mesh parity.

Superseded full src 062942 and consolidated 064033 suites were stopped after
partial runs with no observed failures (roughly 340/351 test cases). Their logs
remain `/tmp/root-src-tests-composite-frontier-current.log` and
`/tmp/root-all-tests-stored-meridian-current.log`; neither is a completed pass.
Only those parity-owned processes were stopped. Other VRML work's test processes
were left running. A fresh required suite must validate the latest stable source.
Other checkout work committed earlier parity edits in 4bbac16; no commit or push
was initiated by this parity continuation.

### Resumed ellipse derivative comparison (2026-10-21)

The completed 074745 whole-file unit check passed millimeters and feet, while
inches retained seven tiny nonzero normal differences on planar face 4913.
Its node counts, triangle order, connectivity and float positions were equal.
The first divergence was ellipse 8213's second derivative tangent Z: reference
`-0.07074311023622008`, source `-0.0707431102362201`. The working budget and
other initial derivative components matched. second-order ellipse evaluation uses the linked
reference sine/cosine; the working JS evaluator still used host trig. Reusing
`evaluateEllipseDerivatives` makes that first step, all retained parameters,
and the whole inch strict rendering exact. No tolerance or normal snapping was
introduced. Reference/source first-step evidence is in
`/tmp/root-nasty-inch-4913-reference.json`,
`/tmp/root-nasty-inch-8213-source-walk.json` and
`/tmp/root-nasty-inch-8213-fixed-walk.json`.

The generated derivative regression checks two frames, two tilts, two independent
ellipse phases and three units: 1,752 reference tessellation first and second derivatives evaluations match
exactly. All eight groups pass after the fix and fail against frozen source
160924. Logs: `/tmp/root-ellipse-derivatives-fixed-controls.log`,
`/tmp/root-ellipse-derivatives-before-controls.log`, and the whole inch result
`/tmp/root-nasty-inch-fixed-controls.log`. The full required suite and strict
gallery initially resumed against 160924, which matches 074745 byte-for-byte;
those runs predate this derivative fix and are intermediate validation only.

### Stored polygon order and natural B-spline geometry (2026-10-21)

Faceted POLY_LOOPs omitted shape traversal's wire order check before
mesh repair. On face 6043 the initial pcurves matched reference, but the missing cyclic
wire rotation retained the wrong endpoint UVs. The replay now orders those stored
curves before healing, and the single-wire orientation correction applies to
faceted pcurves as well. Reference/source UV nodes and triangles match exactly on the
traced face and its neighboring control. All 36 generated frame/warp/orientation/
unit cases pass, together with the existing faceted multiwire and Watson tests
(16 groups). Six of the 12 generated groups fail against 160924. All 30 triangle
order differences in the 768-face faceted socks mesh are removed. The remaining
metadata difference in the direct `buildMeshFromFaces` scratch check was only its
missing public name; the ordinary importer supplies that metadata.

The natural B-spline first divergence was earlier than cavity ordering. Reference
face construction stores Umin, Vmin, Umax, Vmax; mesh generation traverses each
physical edge's increasing parameters and reverses each link for reversed pcurves.
The old code reversed Vmax's complete segment sequence. Natural closed surfaces
also reuse one physical seam edge and allocate both of its pcurves on the first
occurrence. Surface closure tests along U and V uses opposite iso-curve
equality test, independently of STEP's descriptive closed flags. Both contracts now
supply node/link allocation separately from classifier traversal. The small open
face 7339 matches reference at precontrol and every control iteration. The larger
closed face 7637 matches the reference precontrol and first iteration exactly; the
complete socks output now has identical ordered triangles.

The remaining normals on 7637 came from retained XYZ. Comparing reference nodes
against transferred-pole evaluation at the original parameters gives all 90 edge
nodes and 35,716 interior nodes exactly in binary64. Re-evaluating canonical UVs,
or scaling an already evaluated source point, changes cancellation. Natural edge
points now use the shared 3D curve adaptor (with direct face construction corner vertices), and
interiors use the scaled surface cache at retained `nodeEvaluationUvs`. These
working points survive serialization. Whole socks strict rendering passes in
`/tmp/root-socks-natural-working-points-fixed.json`. The generated natural surface
regression covers open, U-closed and V-closed cubic patches in two frames/scales,
two budgets and three units: all 12 groups pass; 11 fail against 160924.

A shared scaled-control-net helper preserves the previous trim/normal caller
policies. Source traces and original reference snapshots remain in
`/tmp/root-socks-7339-{source,reference-subset}.json`,
`/tmp/root-socks-7637-{source,reference-subset}.json` and
`/tmp/root-socks-7637-working-mapped-xyz-probe.mjs`.

Support-bound profiling found that the new face-wide cylinder context called the
B-spline polygon tessellator before a meshing budget existed. The same pcurve
projection is now shared independently of polygon sampling. Bounds consume its
physical ranges and coefficients, retaining coincident closed endpoint vertices
without tessellating them. Bracket pre-mesh work dropped from several minutes to
under a second, and ordinary whole bracket strict rendering passes. An early
reorganization validation caught a missing returned endpoint-seed variable; it was fixed
before the latest 165148 frozen audit/suite began. The partial superseded runs
were stopped and recorded in `/tmp/root-superseded-1615-1609-stopped.json`.

A generated foot-unit budget check then exposed a separate one-ULP seam root.
The reference pcurve fit centers every uncached cylinder U walk before interpolation;
source applied that only to cones and tori. Reference `TARGET_PERIODIC_WALK` and
`TRACE_COMPOSE_PCURVE` prove the difference: fitting a shifted sample lattice is
not equivalent in binary64 to shifting fitted poles. Cylinder walk centering now
matches reference, including cut parameter 0.34500448126905042 and the segmented V
support 0.020241484637965438. All 20 generated B-spline/ellipse projection and
budget groups pass. Evidence: `/tmp/root-bspline-foot-project-reference.log`,
`/tmp/root-bspline-foot-pcurve-pair.json`, and
`/tmp/root-bspline-canonical-walk-varied-controls.log`. This final centering change
postdates snapshot 165148 and needs the final broad validation.

Full spheres now register both occurrences of their shared meridian before the
separate degenerate pole edges, as base triangulation visits edge pcurves.
The retained working circle and surface evaluations also survive public unit
conversion and worker serialization. Four strengthened strict generated sphere
groups pass, including feet; all four fail against the earlier source snapshot.
This removes the full-sphere differences in both buggy assembly and jack.

The periodic latitude-band path now registers the outgoing seam pcurve first:
upper-first traversal encounters the left seam, lower-first encounters the right.
The whole `moon_buggy_asm` strict comparison passes. Generated controls exposed a
second, earlier difference: wire assignment to surface patches calls original-support
periodic wire shift correction before periodic range normalization on the rectangular patch. Its two translations
must remain separate. For the generated lower-first band, the original shift is
-6.2831853071795862 and the patch shift is 6.2831853071795871, leaving the reference
seam origin 8.8817841970012523e-16. Combining the shifts loses this residual and
changes triangulation. The implementation now retains both rail coefficient
translations, derived from the reference support intervals. All eight generated
seam/range/order groups pass in three units with strict rendering. Evidence:
`/tmp/root-torus-order-generated-reference.log` and
`/tmp/root-periodic-torus-staged-shifts-controls.log`.

Snapshot 172528 (manifest a43b01009079746ce2d46493e901ce73c6ecb26b76ce471b3d6eb1b24aae64b0)
includes these changes. Its full strict gallery audit is in progress; the older
165148 required source suite is still running and predates the final cylinder,
sphere and torus corrections. Neither partial run is final acceptance.

The two remaining buggy B-spline faces first diverged before meshing. The endpoint
chord factory evaluated a reversed topological edge by backward linear
interpolation instead of evaluating the stored parameter-increasing degree-one
B-spline. Reference projection coefficients already matched. The backward formula
changed the initial UV by one ULP; wire gap repair then bent a different endpoint pole.
The factory now uses the retained pcurve adaptor. A separate endpoint-domain snap
also discarded residuals when copied representations disabled the iso resolver;
all existing owner pcurves now remain authoritative at their endpoints.

Face 6038 now has binary64-identical UVs and identical triangle order before
control and after both control iterations. Whole `moon_buggy` strict rendering
passes (`/tmp/root-moonbuggy-retained-pcurve-strict.json`). The generated reversed
chord evaluator regression covers cubic/septic edges, both UV axes, both edge
senses and three working scales: four groups pass and all four fail with only the
old factory restored. Four additional public generated trim groups cover planar
and curved supports with rotated placements; all pass. Endpoint-residual controls
pass all nine groups; the previous code fails four. Sixteen existing retained
pcurve/degenerated/C0 controls also pass.

The 172528 frozen gallery predates these last two pcurve fixes. Current rear
still has strict differences on spherical face 726540 (four ordered triangles,
three normal F32 scalars) and extrusion face 544910 (one normal F32 scalar).
Current jack also retains its earlier differences. Detailed comparisons remain
in `/tmp/root-rear-retained-pcurve-strict-faces.json` and
`/tmp/root-jack-retained-pcurve-strict.json`; tolerant face counts are not evidence
of strict completion.

Spherical projection now follows angle normalization's
-machine precision threshold. A negative atan2 residue smaller than
machine epsilon clamps to zero before line fitting's periodic correction. The old
unconditional +2*pi changed a latitude into a straight pcurve when reference selected
an interpolated pcurve. Six seam-threshold groups across radii and axis frames
pass; all six fail before the correction. The original placed reference meshing
trace confirms the spherical face's range metric and triangle order. An isolated
traceOnly remesh loses the assembly placement, so its metric is not the oracle
for an original placed triangulation.

The final rear discrepancy was a second normalization during assembly export.
The face serializer already followed unit direction transformation's identity/translation/
uniform-scale rules; result-writer used the generic direction normalizer again.
Both stages now share transformDirection. Four translated synthetic reference
normal groups pass (two fail with the old result writer), along with all five
existing triangulation-location and placed-instance groups. Whole rear strict
rendering now passes in `/tmp/root-rear-reference-direction-strict.json`.

The first turbine torus differed at physical rail allocation. A latitude's
increasing curve parameters can decrease in U. Both node allocation and segment
creation now follow those physical parameters; link orientation separately
follows the material wire. Frontier element order already matched before this
change, but later surface insertion exposed its different internal link IDs.
After correction, all final triangles on face 20270 and the whole turbine strict
comparison match reference. The seam endpoints now retain their own pcurve UVs
before mesh repair, which reads arrays in increasing curve parameters and updates
them in stored wire order. Reference patch centering also replaces ceil-based period
alignment for complete latitude rails; a sub-ULP endpoint gap must not move a
whole circle into the next patch. Expanded generated controls cover both curve
axis directions independently, both bound orders, both phases/ranges, and three
units: all 32 groups pass. Latest whole turbine and buggy assembly strict checks
still pass (`/tmp/root-{turbine,buggy}-reference-endpoint-order-strict.json`).

Current strict results account for 87/88 gallery models; jack remains incomplete.
The 172528 frozen complete gallery reports 84/88 because it predates the buggy,
rear and turbine corrections. The older 165148 required source suite has failures,
including timeouts and internal range/budget assertions. These remain unresolved
until checked against current source and reference evidence; no test expectations
have been weakened to hide them. Targeted current reruns are in
`/tmp/root-latest-required-failure-controls.log`.

### Continued spherical and planar frontier investigation (2026-10-21, evening)

- Closed spherical circles which cross the pole seam now use the existing generic shell assembly circular replacement-edge replay. Reference chooses U=0 against its fictive pole wire, intersects translated stored coefficients, creates the cut vertex from the surface, and independently tessellates both retained 3D curve intervals. Eight generated oblique caps pass strict rendering comparisons across millimetre, inch and foot output units. The previous endpoint-opening implementation failed all eight controls.
- Closed planar ellipses now restore both bounds of the transferred increasing 3D curve parameter interval before pcurve registration. A reversed polygon ring omits its lower endpoint; deriving a new upper bound from the first remaining sample discarded the real seam. All four outstanding elliptical planar caps now have bit-identical scaled frontier UVs and pass the complete strict public comparison. Eight varied generated ellipse controls pass across three units; these are compatibility controls (the earlier implementation also passes them), not an isolated regression demonstration.
- Removed the obsolete two-meridian spherical complement sampler. It replaced reference cubic pcurves with constant-U rails and bypassed physical pole-edge allocation. The ordinary projected spherical wire path now handles this topology. Pcurve construction's isocurve detection branch preserves the original source parameter when both endpoints are isocurve extremities and all interior 3D curve samples match that isocurve within linear tolerance. Reference and source now agree on all 25 poles of both generated pcurves and every scaled frontier UV for the inspected spherical complement. Eight generated meridian complements pass strict rendering comparisons across three units.
- The latest whole Jack strict audit (`/tmp/root-jack-reference-spherical-isoparametric-strict.json`) leaves three differing meshes: 26 (periodic B-spline support), 27 (mixed spherical trim), and 55 (linear extrusions). The spherical complement and four planar caps now pass. No model-specific production conditions were introduced.
- The earlier frozen full `npm run test:src` completed with 3,024 passed, 22 failed, 11 skipped and 5 todo. This is not a clean required-suite result. Several failures concern older manually overridden private settings/count assertions; others concern tolerances, projection and performance and remain under investigation. The complete current-source strict gallery and consolidated suite must still be rerun before claiming completion.

- The periodic NURBS two-circle band now registers increasing 3D polygons independently of classifier traversal and allocates both shared seam pcurves together. Replayed reference transfer, face healing and shell assembly dispatch translations retain their separate coefficient rounding. Both circular rail parameter vectors and all 123 scaled frontier UVs match reference exactly for the inspected band; its whole public mesh passes strict rendering parity. The remaining Jack meshes are 27 (mixed spherical trim) and 55 (linear extrusions).
- Eight generated rational NURBS band controls vary uniform scale, cyclic coordinate permutation and both bound orders; all pass strict comparisons in millimetres, inches and feet (24 cases). These controls also exposed two general omissions now corrected from reference source: missing seam repair reverses inconsistent open-wire orientations, and surface parameter subdivision clips the nonperiodic row range before analytical surface-node generation. Reference cached working-unit point evaluation and retained circle parameters are preserved for exported normals.
- Approximate analytic pcurves on B-spline supports now recompute uncached endpoints through point projection after line fitting requests recomputation. Reference uses extrapolated projection from the previous UV only for interior points. An inspected circular endpoint was the first binary64 divergence; eight existing annular and varied analytic B-spline controls pass after this correction.
- The independent tolerance-map CPU profile reproduced setup in 87.6 seconds with 310 faces, 1,119 edge-owner groups and 310 tolerance entries. Projection and extrema setup dominate; the existing 70-second regression test is still pending a general performance fix, and its timeout has not been relaxed.

- Mixed periodic spherical trims now compose their stored B-spline and circular pcurves through the shared reference periodic-cut machinery, replacing the old bisection seam search and normalized-UV sampler. The inspected mixed trim's two stored spline bases and exact seam parameter agree with reference, and its complete public face passes strict rendering parity. Only Jack's mesh 55 (four periodic analytic extrusions) still differs.
- Reference shape healing inserts the physical pole seam before mesh repair checks intersections. The spherical checker now uses that composed physical wire in stored pcurve order, including generated edges, rather than closing the original open pcurves across a period. The latter invented a crossing and incorrectly amplified valid circular polygons to failure. Eight generated mixed trims with varied support axes, radii and equivalent edge representations pass strict rendering in millimetres, inches and feet (24 cases); working-unit sphere evaluation removes the inch-output residue.
- The focused generated spherical and NURBS controls now pass 40 groups. The full gallery audit frozen at 18:48 completed at 87/88 passing; its sole failure is Jack and it predates the latest NURBS/mixed-sphere changes. A new consolidated npm test started on the 19:07 source snapshot (/tmp/root-consolidated-evening.log) and remains in progress. It also predates the latest mixed-sphere changes, so final current-source acceptance remains outstanding.

### Periodic analytic extrusion projection and dispatch (2026-10-21, later evening)

- The four remaining default-unit extrusion faces now agree with reference on every stored pcurve pole, scaled frontier UV, initial triangle, exported triangle order, position Float32 and normal Float32. The complete default Jack model passes the strict public comparison (`/tmp/root-jack-reference-extrusion-geometry-only-strict.json`, 32.61 seconds). This is a complete-model result; broader gallery and changed-unit acceptance remain separate checks.
- Replayed pcurve construction's retained line fitting endpoints and continued pcurve fitting. Its non-recompute endpoint branch continues before updating the projection gap, so the first interior solve must retain the final line fitting probe gap. Cached endpoint branches also select the saved point for seam correction. Both independently projected B-spline owner lattices match reference exactly after these corrections.
- Topology repair's projection cache holds only the preceding physical curve's two endpoints. Partial shared-edge replacements must update that cache independently before the next fragment/edge projects. Earlier owner cuts now propagate chronologically, and later owners fit their own pcurves over the inherited intervals rather than reusing an unsplit full-edge interpolation.
- Physical wire allocation preserves source edge order and increasing 3D polygons, while classifier traversal follows wire orientation. Both generated seam pcurves and their links are registered at the first seam occurrence. The stored triangle node order now drives extrusion refinement directly; the earlier inserted-first rotation heuristic is no longer selected by this path.
- STEP transfer, face periodic wire shift correction, shell assembly periodic wire shift correction, and wire assignment to surface patches patch reassignment retain their separate coefficient transforms. Ordering representatives do not mutate the original stored pcurves before complete-wire composition. Reference patch reassignment uses the computed trimmed grid width; opt-in COMPOSE_PATCH_TRANSFORM diagnostics expose this matrix without changing reference geometry.
- Edge range copy and curve range alignment now share one periodic replacement helper, including translated line pcurves. Mesh sampling evaluates the final transformed coefficients through the actual retained fragment's adaptor domain. The trimmed extrusion support bounds also reach surface parameter subdivision, preserving their computed period and strict range clipping arithmetic.
- Kept geometry preparation independent of tessellation: an initial context implementation tessellated B-splines while import bounds had no mesh budget, making Jack setup excessively slow. A reference CPU profile located this call. Geometry-only projectBsplineEdgePcurve preparation replaces it; fresh Jack setup completes in 4.19 seconds and the full strict model audit returns to 32.61 seconds. The affected validation runs were stopped and restarted rather than treated as successful checks.
- Reference face deflection calculation raises control deflection to twice maximum face tolerance, independently of the boundary budget. The extrusion replay now applies that floor to the authoritative working-unit deflection. Synthetic circular and elliptical supports, closed and notched companion rails, two seam phases and millimetre/inch/foot output now pass all 24 strict public comparisons. The repo-owned generated regression suite is strengthened to those 24 cases. Working 3D frontier coordinates, original topological endpoints and working surface interior positions retain their provenance through allocation for float normal accumulation.
- One complete-model foot-unit control still differs: an extrusion retains two extra nodes/four extra triangles. Its reference and source 3D interpolation samples agree exactly, while the first reference global UV and stored B-spline poles differ. Additional opt-in EXTRUSION_EXTREMA_PLANE diagnostics establish that the reference projection adaptor uses a differently normalized direction than the final stored surface. The adaptor construction is under investigation; no fitted coordinate adjustments or output quotas have been added.
- The strict 88-model gallery and source suite on checkpoint 20:18 are running (`/tmp/root-gallery-strict-reference-extrusion-current.log`, `/tmp/root-src-reference-extrusion-current.log`). The older 19:07 consolidated suite is also still running and has reproduced existing failures. None of these incomplete or older runs is a clean final acceptance result.


### Extrusion working-unit and natural-domain verification (2026-10-21, 20:45)

- The complete extrusion body now passes strict public-WASM comparison in millimetres, inches and feet, and with absolute deflection 0.035 mm and angular deflection 0.37. Positions, normals and ordered triangles agree; the default model has 10,674 triangles in millimetres/inches and 10,670 in feet. The previous foot discrepancy came from distance extrema on an extrusion storing a 3D vector, implicitly converting it to a normalized unit direction for point projection/orthonormal frame, while retaining the original vector for its final V dot product. Projection continuation also now operates in working UV coordinates before document-unit conversion. These are reference operation-order corrections, not fitted values.
- Reference projection cache selection can reverse the pcurve fit's sample walk. Both analytic and B-spline interpolations now visit the selected endpoint first, preserve line fitting's gap until the first interior solve, and return the samples in increasing parameter order. Generated oblique elliptical rational trims exposed and verify this branch.
- Curve sampling and the subsequent 2D deflection split now consume the same authoritative working-unit budget. Previously the split could fall back to a separate document bounding-box estimate, inserting an extra point even though curve sampling matched reference.
- Twenty-four additional strict oblique extrusion cases vary two support axes, circular/elliptical supports, straight/rational curved trims and three output units. The last two circular curved-trim failures were traced through PROJECTION_NEWTON: reference and source had identical target, seed, derivatives and first step, but source rejected the valid step against a seed-sized U range. Extrusion parameter bounds uses circle start parameter=0 and upper parameter bound=2*pi; circle descriptors omit an explicit domain, so the generic Newton wrapper now supplies that natural range. All 24 cases pass after this correction.
- The 20:18 frozen complete gallery finished with 88/88 strict comparisons passing. A fresh 20:45 source snapshot (manifest SHA-256 679f21b228170927326dd396522f65b2ac55d028314eed67f73a65da32613a9e) is being audited because the subsequent generic working-unit and natural-domain fixes require independent gallery acceptance. The required full suites still have unresolved failures and are not clean acceptance evidence.

- Refreshed AP203 browser gallery completed 108/108 cards, 54/54 models with no face-level mismatches. The Jack viewport was captured and inspected with 337 compared faces and all four mismatch categories zero (`/tmp/root-jack-reference-parity-viewport.png`). Browser summary comparison remains distinct from the strict full-buffer audit.
- Reference TraceStepTopology confirms exact line-revolution meridians become degree-one pcurves; the old lattice unit test incorrectly expected cubic interpolation for that branch. The test now verifies degree one separately and keeps the exact 23-sample cubic lattice assertions on a curved, code-owned meridian control. Reference reports degree three, 25 poles and the asserted knot values for that control. All six groups pass.
- Reference original meshing trace on compact extrusion face 344 confirms 27 nodes/26 triangles. Raw all-part helper settings use linear deflection 0.008641497642316327 and produce 31/30; public prepared free-shape settings use 0.008314497642316327 and produce reference 27/26. A generic test helper now captures ordinary prepared mesh jobs without tessellation; the existing ten-face count regression uses those settings and passes without changing its expected counts.

- The 19:07 frozen consolidated npm test completed: 3,140 passed, 20 failed, 11 skipped and 5 todo (3,176 tests, 6,345 seconds). It predates the final extrusion changes and is not a clean acceptance result. Focused current reruns confirm the unchanged conical rail counts pass when the public prepared shape settings replace three manually overridden all-part fields. The B-spline grain test now preserves the reference scale-poles-before-evaluation order; the original placed midpoint trace matches exactly, and both grain/cache-probe groups pass.
- The tolerance-map CPU profile identifies two complete reconstructions of the same projected pcurve within each owner selection. Owner evaluation now passes its immutable projection to both the endpoint-line probe and final evaluator, keeping the cache local to that operation. Both straight and curved regression controls fail before the change (two extrema lattice builds) and pass after it (one), with identical poles, knots, sampled UVs and XYZ. The unchanged tork 70-second child timeout now passes in 46.96 seconds; the preceding attempt without projection reuse timed out. No timeout was raised.
- Additional direct reference topology tracing confirms the generated cylinder edge's stored tolerance is 0.00002745308995819538 at millimetre transfer precision 0.001. Its isolated tolerance test now supplies that reference projection context explicitly, retaining the exact tolerance and bounding-box assertions; all five groups pass.


### Changed-unit gallery and shared intersection vertices (2026-10-21, 21:08)

- The complete 20:45 strict gallery audit finished at 88/88 passing. Both refreshed browser galleries also completed (68/68 PCB cards, 108/108 AP203 cards), with 34/34 and 54/54 models reporting no face-level mismatches. Both viewports were captured and visually inspected; these remain default-parameter results.
- A full inch-output strict audit on the 20:58 snapshot exposes additional differences. Two connector variants share a planar boundary whose second intersection vertex first diverges after an earlier split clears shared parameterization. The edge evaluator uses the 3D curve only while the representations share a parameterization. After a split clears that flag, it evaluates the pcurve through the surface adaptor. The analytic intersection replay now follows that distinction, including edge splitting's distance check.
- Healed intersection vertices retain their original working coordinates before conversion to document coordinates, with serializable provenance restored after worker cloning. Replacement edges in the shared topology carry that provenance to every owner. This prevents a divide/multiply round trip from perturbing indexed triangulation positions and normals. Both complete connector variants pass strict inch-output comparison after the correction. Six structural regression groups vary cyclic coordinate permutations and direct/cloned mesh jobs over a minimum two-face public subset, each in millimetres/inches/feet: all 18 cases pass. All six groups fail on the frozen source before this correction.
- The inch audit still has unresolved differences in other models, including small B-spline frontier-coordinate residues and triangle order on periodic surfaces. Default 88/88 parity is not equivalent to all-parameter completion. Required full-suite failures are still being investigated; no clean suite result is claimed.

- Reference ellipse interpolation diagnostics now honor explicit shape-healing traces as well as a current edge record. This exposes the complete 23-sample input and 25-pole result during early projection, before STEP binds an edge id. For the remaining tilted-cylinder investigation, all 23 UV samples and all 25 initial poles are bit-identical; the first difference is later coefficient placement. Reference edge curve repair calls periodic wire shift correction, and Perform calls it again after a generated pcurve marks the wire fixed. The owner cut-vertex context had replayed only the first call. Its two-pass replay now produces the exact reference cut UV and working XYZ; the complete Mohne inch comparison passes.
- The earlier-owner circle correction is verified against reference shell assembly line diagnostics: the source previously projected a later cone on [7.044..., 9.424...] while reference had already copied it into [0.760..., pi]. Using the shared edge range copy/periodic-placement helper changes the later selected seam from 2*pi-minus-one-ULP to reference zero and the cut from 2*pi-plus-one-ULP to reference 2*pi. The complete reference model passes strict comparisons in millimetres/inches/feet with both direct and cloned mesh jobs (six cases).
- A three-face extracted owner control was investigated but did not preserve reference shell grouping, so it was not used as parity acceptance; the regression uses the complete repo-owned model. The remaining inch audit failures are Jack and st203-bapl. Their current surface traces are under investigation.

### Continuation: reference iso curves, intersection provenance, and projection sampling (October 21, evening)

- Snapshot `20261021-215803` passed all 88 default gallery models with strict rendered attributes and triangle order. Its inch audit passed 87/88; a later complete import still reports 18 ordered-triangle differences on its two B-spline faces (`/tmp/root-inch-bapl-adaptor-strict-comparison.json`). Final whole-gallery reruns are still required after the later shared changes.
- Generated NURBS seams now follow isoparametric 3D curve reconstruction: extract the working-coordinate iso, segment its homogeneous pole lattice, then run the ordinary curve adaptor. Reference B-spline isocurve extraction diagnostics identified the earlier knot-span divergence; knot span lookup uses the adjacent IEEE spacing for knot coincidence. Rational trim decoding now keeps the weight after every spatial coordinate, including 3D curves. The original inch seam's raw and trimmed poles/weights, frontier UVs, normals, and triangle order match reference. Varied periodic-band controls and the dimensional knot-insertion controls pass.
- Periodic composition preserves the intersection solver’s line parameter instead of substituting a later trimmed-adaptor endpoint evaluation. Reference shell assembly retains intersection parameter on the first curve; both parameters match the reference curve-only oracle across degrees 2, 3, and 5 and three unit scales. The dependent cone and the whole original inch control now pass strict public-WASM comparison.
- Synthetic subset placement now emits valid STEP real literals with a decimal mantissa and uppercase exponent. The previous lowercase exponent caused the STEP lexer to discard tiny direction components. Correcting the generator preserves those components in both implementations; all 18 direct/cloned periodic-wire controls pass. This is a fixture serialization correction, not a production geometry normalization.
- Surface distance search initialization raises an axis from 44 to 300 grid samples when its boundary iso satisfies degenerate isocurve test's first derivative threshold in working coordinates. Porting this policy reproduces the first foot-unit projection roots and all 23 interpolation inputs. The retained periodic-band/cone regression now passes strict comparison in all four parameter sets, including feet.
- point-to-surface projection compares distances after square root. Squared-distance improvements can become equal gaps and must retain the earlier solution. Scaled/transposed singular-iso controls exposed and now verify this tie behavior against reference.
- The remaining assembly edge refinement divergence was isolated with `TraceBSplineCurveProjection`: poles, range, budget, and all but the first refined parameter were identical. Curve point evaluation uses local position evaluation at trim endpoints when chord deviation function constructs its chord. The shared working curve evaluator now retains that behavior. Its original edge parameters match reference. The complete assembly still requires downstream trace comparison. Eighteen varied degree/unit/trim controls pass.
- Earlier frozen source-suite run `/tmp/root-src-reference-extrusion-current.log` completed with 3134 passed, 22 failed, 11 skipped, and 5 todo (3172 tests, 6257.6 seconds); it predates these fixes and several corrected reference test contexts. A fresh `npm run test:src` is running on snapshot `20261021-221908` (manifest SHA-256 `1af9549407d25c1ff61fc087afed121f9eafc27c30c3511f08999780c8e93d41`). Do not infer full-suite acceptance from focused controls.
- A fresh whole-model foot comparison still has differences on a direct B-spline face and a toroidal band. No foot-gallery completion or all-parameter parity is claimed yet.

### Boundary iso cache state and live cleanup neighbors (2026-10-21, 22:45)

- Reference `TARGET_PERIODIC_WALK` established that all 67 3D targets and raw projected UVs already matched on the remaining boundary-iso trim. The pcurve fit substitutes the first isoline endpoint before consulting the cache, leaving the cache-hit flag false even when line fitting used a cached endpoint. The JavaScript closed-axis walk now follows this branch and recenters the complete interpolation lattice before fitting. Six synthetic rational closed-support controls vary radius and millimetre/inch/foot scales, with and without a cached first endpoint; every interpolation sample matches the reference projector exactly.
- The other assembly face's boundary insertion geometry, triangle IDs, circle selection, and first cavity deletions matched. Opt-in reference link-slot diagnostics located the first divergence in polygon cleanup: JavaScript's retained array iterator could visit a link removed by an earlier triangle deletion, then enqueue another interior victim through its deleted indexed slot. Link cleanup removes that future neighbor from its live list. Ignoring deleted slots in the vertex cleanup walk restores all 152 frontier deletion slots exactly, then reproduces the reference control insertion history and public triangle order.
- Both previously failing inch assembly faces now pass strict public-WASM comparisons with zero position/normal scalar differences, exact ordered triangles, and identical retained/unused nodes (`/tmp/root-unit-bapl-deleted-neighbor-strict.log`). Complete-model and whole-gallery acceptance remain independent checks.
- Refreshed AP203 browser gallery completed all 108 cards and all 54 models reported no face-level mismatches; its first rendered pair was captured and inspected. The PCB gallery had 67/68 ready at its latest check and must still be checked for completion.
- Snapshot `20261021-224450` (manifest SHA-256 `34ce2f368d3b288d8ffefae7857e55d3887ff670493c7dc9374f7e05db5005cf`) starts fresh strict default, inch, and foot gallery audits. The source and consolidated full suites running on snapshot `20261021-221908` predate the two later fixes; their final results must retain that boundary.

### Trimmed torus periods and 3D endpoints in the projection cache (2026-10-21, late evening)

- Strict gallery audits of snapshot `20261021-224450` completed with 88/88 default and 88/88 inch models passing. Both assembly faces also pass the four-parameter retained-owner regression. These runs predate the subsequent foot fixes and are not final verification of those changes.
- Reference `COMPOSE_PATCH_TRANSFORM` located the foot torus's first divergence: its rectangular U support stores independently rounded bounds, so their difference is one ULP below `2*pi`. The latitude context now constructs the actual composed rail/seam wire, applies original-support periodic wire shift correction, then applies wire assignment to surface patches' patch translation using the subtracted U and V periods. Range splitting retains those same support bounds. The original foot face now passes strict public output comparison; 72 varied torus control groups pass, including reverse circle directions, opposite wire order, three units, and cuts whose periods round above and below `2*pi`.
- The remaining periodic B-spline face had identical source/reference 3D projection targets, but reference selected a reverse interpolation walk. The source cache had collapsed both endpoints of a closed circle to one angle and compared coordinates evaluated before unit transfer. Cache endpoints now use the retained conic interval and working-coordinate point evaluation, with working-unit thresholds. First/last circular and B-spline evaluations match the reference diagnostic across varied degrees, frames, radii, trims, and unit scales.
- A boundary-iso endpoint must keep its exact upper-seam coordinate when it starts the reversed analytic projection walk; it does not pass through the independent global projector's canonicalization branch. Preserving that branch restores the reference cubic pcurve coefficients and all downstream triangulation on the original face.
- The complete foot-unit Jack import now passes strict public comparison (`/tmp/root-foot-jack-working-endpoint-and-patch-public.json`, 31.02 seconds). The expanded retained-owner suite and associated analytic/oblique wire controls pass all 19 test groups. A full foot-gallery audit still has a separate PCB discrepancy and an expensive import in progress; all-parameter acceptance remains incomplete.

### Original triangulation location and rectangular extrusion bounds (2026-10-21, continued)

The next foot-unit placed-instance divergence was the range splitter's working location. assembly
reuses the first placed triangulation for later occurrences of a shared shape. The source had
remeasured each face under its later occurrence location. The reference reader's stored triangulation location
reproduces the exact range metric and restores the two differing triangles. The complete affected
import now passes strict rendering, and a regression checks every placed occurrence of its shared
B-spline face through ordinary complete-model serialization. Test helpers retain source job markers
through serialization because assembly job order is not the public mesh order.

The default and inch galleries at checkpoint `20261021-230942` both passed 88/88. A newer default
run includes the triangulation-location fix. The foot run on that earlier checkpoint finished
81/88; the already corrected placed-instance case is one of its seven failures. Remaining foot
failures require new comparisons and are not waived by the default/inch results.

An additional transformed inch regression first diverged at an adjacent periodic extrusion,
producing 9,752 triangles instead of the reference reader's 4,783. The closed-rail shortcut placed a seam endpoint
on the opposite period while leaving its interior samples on the previous period. Analytic periodic
extrusions now use the existing composed physical-wire replay before the B-spline shell fallback.
Rectangular surface trimming calls periodic interval adjustment on both bounds; retaining
those independently adjusted bounds also preserves the trimmed period used by shell assembly. Merely
recomputing `lower + naturalPeriod` loses one bit and changes hundreds of ordered triangles.
With both bounds retained, that transformed inch case passes strict positions, normals and ordered
triangles. The earlier 38-case conic/extrusion controls passed before retaining the final upper bound;
the subsequent strengthened 46-test run has 45 passes and one tiny normal-only residual on a different
inch subset. That residual remains under investigation.

The raw high-aspect and mixed torus tests mixed candidate buffers with reference committed node counts.
They now import the complete model and compare reference committed faces, including normals and ordered
triangles. Their original committed counts remain asserted. The two mixed-torus tests pass, as do
the high-aspect/short-arc controls. The seam-tie test also had an incorrect projected-UV expectation;
a valid curved closed support and a live reference diagnostic now verify first-boundary tie retention.
Its seven-test file passes. These are oracle/stage corrections, not production count adjustments.

The earlier immutable source suite finished with 3,177 passes and 23 failures; it predates these fixes
and the refreshed diagnostic WASM. Nine failures were an absent `TracePowerEvaluation` binding in the
old diagnostic module. Relinking the existing CMake target output restored that API and all nine
focused power controls pass. A fresh repo-owned source suite and inch audit run from checkpoint
`20261021-234405`; no complete-suite acceptance is claimed yet. Package metadata advances to 0.0.37
for the release-facing library changes. The public dist oracle is unchanged.

### Transfer reprojection precision and independent curve-projection state (2026-10-22)

The default strict audit including the stored triangulation location completed at 88/88. Both
browser galleries also completed, with all 34 PCB and 54 AP203 pairs reporting no face-level
mismatches. Screenshots were captured and visually inspected. These browser runs predate the
subsequent transfer precision and projection-state fixes.

A foot B-spline face next diverged at the first interpolation endpoint of a replacement supplied
pcurve. Reference diagnostics show pcurve validation rejecting the supplied curve
at STEP transfer, then calling missing pcurve construction with the unrounded representation precision. Source
had used the later rounded shape-process precision. The replacement path now preserves its actual
transfer stage. The complete affected import passes strict rendering, all four complete-model
unit/deflection variants pass, and 14 broader retained-pcurve/tolerance controls pass.

The LQFP foot mismatch was isolated further: its first 22 projected samples agreed, but the final
endpoint's point projection differed. Extrema seeds and the first iso iterations were exact. At the first
differing alternating iso, all extracted poles and both global/local root calculations agreed.
When a local point-to-curve search ties the previous extremum, the solver still updates the
point and its curve parameter. It keeps the distance measured by the earlier 25-segment probe
separate. Later polyline projections compare squared distances against that sampled distance
squared and keep the current point on a tie.

A minimal four-pole polynomial from repo-owned public data tests the local/sampled state in six
scale/translation variants. All six pass; the old implementation fails five. Existing reference
curve/iso controls pass 21/21. Scoped replay now passes all 24 previously differing LQFP faces,
including Float32 normals and ordered triangles; a complete import is running before acceptance.

Six PCB count regressions now compare committed complete-import face nodes, normals and ordered
triangles with the public reference oracle instead of raw candidate-buffer tables. Their seven-test
selection passes. The donor override test also compares the reference 3D polygon in the donor's
start/end direction; its old hand-written table reversed one rail. That focused control passes.
The latest strict spherical/extrusion control selection remains 45/46 because of two near-zero
normal components on one inch planar subset. Full source and consolidated suite acceptance and
remaining foot-model failures are still open. Checkpoint `20261022-000048` records the current source
and tests; earlier immutable suite/gallery runs must not be reported as validation of later fixes.

### Retained cone/sphere coordinates, cone wire healing and corrected cache precision (2026-10-22)

The complete LQFP foot import now passes strict public comparison, following the 24-face control.
All seven failures from the earlier 81/88 foot audit have subsequently passed individually through
complete public imports. This does not replace a fresh complete gallery audit.

Two conical failures exposed distinct reference stages. Retaining the original working-coordinate
frontier and transferred interior point evaluation points avoids a document-unit divide/multiply round trip before
poly normal accumulation. The complete affected assembly passes in millimeter, inch and foot, and
25 broader cone controls pass. Separately, reference wire gap repair bends adjoining pcurve
coefficients only after validating the candidate against edge/vertex tolerances. The analytic cone
wire replay now runs the existing validated healing helper in reference slant coordinates before node
allocation. Both affected conical faces and the complete foot import pass strict comparison;
30 cone/assembly controls pass.

A projected B-spline endpoint cache used the original transfer precision after reference
face repair had corrected the face precision. The reference line fitting trace rejects the
last endpoint cache entry at that corrected tolerance and restarts point projection. Using the corrected
face settings for both precomputed cache walks and dynamic cache lookup reproduces that decision.
The complete foot import and its public regression pass; 31 broader projection/tolerance controls
pass. Transfer-time replacement pcurves continue to use their distinct unrounded transfer precision.

The remaining two tiny spherical normal differences also came from working-coordinate loss.
Evaluating the transferred sphere at the retained interior UV reproduces the reference reader's stored positions
exactly; scaling a document-space point evaluation does not. Single-circle caps now preserve those working points.
All 18 spherical seam/single-circle controls pass, including the previously failing strict inch case.

The ruled-edge regression previously sampled raw topology without complete shared-edge preparation.
Its public prepared faces match reference at both requested deflections, including ordered triangles
and Float32 normals. It now asserts that stronger complete-import contract. A separate full-import
quarter-deflection check exposed four tori using the edge deflection for surface spacing. Reference
toroidal surface node generation uses the stored face deflection, after
mesh deflection raises it to twice the maximum topology tolerance. Applying the existing face
budget reproduces all accepted surface candidates and makes all four scoped tori pass strict public
comparison. Two extrusion control meshes at that finer deflection remain under investigation.

Checkpoint `20261022-002107` starts new source/consolidated suites and a full strict foot audit with
the cone, cache and sphere changes. It predates the subsequent torus face-budget fix and prepared
ruled-test update; final acceptance must account for that distinction. The public dist oracle remains
unchanged. No complete-suite or all-parameter parity is claimed.

The extrusion trace first diverged at the control pass's stored support points: the source
re-evaluated boundary UVs on the extrusion, while reference deflection-controlled Delaunay refinement
measured the physical 3D polygon retained by mesh generation. Passing the existing working boundary
positions to the controller makes both quarter-deflection extrusion faces pass strict comparison.
The four torus faces also pass at one-eighth deflection. A new complete-model regression exercises
both fine deflections, including unused nodes, normals and ordered triangle connectivity.

The complete quarter-deflection import passes after those changes. One-eighth deflection exposed
additional missing reference stages rather than a need for a fixture-specific mesh rule:

- Pcurve deflection refinement checks each nonplanar owner in meshing order. The shared
  circular refinement previously visited spherical owners only. Retained B-spline-owner pcurves
  now contribute their recursive splits too, preserving the original curve-node-count prefix for
  each owner. Reference diagnostics show five additional shared-circle samples, reproduced exactly
  by the existing raw pcurve evaluator.
- Linear-extrusion owners now validate retained same-range spline pcurves through the reference
  23-point edge validation measurement. Fresh nearest projections underestimated the edge tolerance.
  Both affected reference tolerances are reproduced exactly; their propagated face budget also feeds
  the extrusion range splitter and control loop. Thirteen broader extrusion/tolerance checks pass.
- Spherical circle owners also require validation of the accepted UV chord/interpolant. Measuring
  that retained evaluator reproduces both reference tolerances on the two remaining cylinder-adjacent
  edges exactly. Their vertex tolerances determine the cylinder's reference UV metric. A complete
  two-deflection regression is running with this validation path.

The snapshot gallery audit at `20261022-002817` finished default at 87/88 and found two connector
normal regressions in inch/foot. Reference 3D curve traces isolated the regression to working-coordinate
provenance lost by the shared pcurve-healing sample clone. The clone now preserves XYZ, circular,
elliptical, spline and working-UV metadata. The changed coordinates become invalid if callers
mutate either clone, as covered by a focused provenance regression. Both complete connector models
pass strict rendering in inch and foot, the translated assembly still passes all three units,
and all six normal-retention controls pass. The default `hose-fitting` mismatch also passes with
the preserved clone metadata. These focused corrections postdate the snapshot audit; its failures
are not erased or presented as a clean current all-gallery run.

The complete fine-deflection regression now passes at both one-quarter and one-eighth settings,
including all mesh metadata, retained unused nodes, Float32 normals and ordered triangles. Eleven
focused retained-tolerance/provenance checks also pass. Two old cylinder fallback selectors based
on exact edge/pole counts and a fitted normalized-deflection threshold have been removed: the
reference frontier already handles their supported line/circle/spline wires, including these varied
fine-deflection cases. A fresh immutable acceptance run follows these final changes rather than
reusing the earlier snapshot suites.

Checkpoint `20261022-005200`, manifest
`77bdea9af5149dabbab0311208a3cd17bbf529e8a4aa6a0982e46c1e37e0d7c3`, includes all retained-owner
validation, sample-provenance, fine-deflection and cylinder-selector changes above. New
`npm run test:src`, `npm test`, and complete default/inch/foot strict gallery audits run from
that immutable source/test snapshot. The former snapshot suites were stopped as superseded; they
must not be counted as successful current verification. The two requested browser galleries are
also being reloaded against the current source after the last production edit.

Both browser galleries completed after the final production edits: PCB 68/68 cards with 34 clean
pairs, and AP203 108/108 cards with 54 clean pairs. Screenshots
`/tmp/root-pcb-reference-parity-20261022-0057.png` and
`/tmp/root-ap203-reference-parity-20261022-0059.png` were captured and visually inspected. The dedicated
automation browser was then closed to release rendering resources while the immutable suites and
three unit audits continue. This browser result does not substitute for their pending strict checks.

The strict default gallery audit from checkpoint `20261022-005200` completed successfully at
88/88 models with exit status 0. The matching report is
`/tmp/root-gallery-strict-default-retained-owner-validation-and-provenance.json`. Inch/foot and
both complete suites remain pending; no broader acceptance is inferred from the default result.

The corresponding strict inch audit also completed at 88/88 with exit status 0:
`/tmp/root-gallery-strict-inch-retained-owner-validation-and-provenance.json`. Both full galleries
therefore pass strict default and inch comparisons on the final runtime snapshot. Foot and the
complete source/consolidated suites are still running.

After the final snapshot, only two JSDoc lines in `reference-spherical-owner-tolerance.mjs` and
indentation in the translated-normal test were adjusted. A recursive source comparison confirms
that the JSDoc file is the only production file differing from the frozen source; its executable
code is unchanged. Do not restart these acceptance runs merely for those comment/format edits.

The final strict foot audit completed at 88/88 with exit status 0:
`/tmp/root-gallery-strict-foot-retained-owner-validation-and-provenance.json`. Thus all 264
complete-model comparisons pass across default, inch and foot settings on the final runtime
snapshot, including all seven original foot failures. Both browser galleries and the complete
quarter/eighth-deflection regression also pass. The two repo-owned complete suites are the
remaining acceptance checks and still show no failing cases while running.

The complete `npm run test:src` run from checkpoint `20261022-005200` finished with exit
status 0: 3,280 tests, 3,264 passes, zero failures/cancellations, 11 skips and five TODOs.
Its log is `/tmp/root-src-retained-owner-validation-and-provenance.log`. The consolidated
`npm test` run remains active and has not yet reported a failing case.

Final acceptance is complete. `npm test` finished with exit status 0: 3,308 tests across seven
suites, 3,292 passes, zero failures/cancellations, 11 skips and five TODOs. Its log is
`/tmp/root-consolidated-retained-owner-validation-and-provenance.log`. Together with the successful
standalone source suite, all 264 strict gallery comparisons, both fine-deflection complete-model
controls and the inspected browser galleries, these results validate the final runtime changes.
`git diff --check` is clean. Package and lockfile metadata are both 0.0.37. The checked-in public
WASM/dist oracle is unchanged. No commit, push, release, branch or worktree was created for this
continuation.
