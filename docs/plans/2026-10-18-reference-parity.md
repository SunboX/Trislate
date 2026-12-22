# Reference parity investigation

Goal: make the JavaScript public importer agree with the checked-in WASM on both complete comparison folders, including geometry, normals, connectivity, retained nodes, hierarchy, colors, units, and nondefault parameters.

Work in the current checkout. Use reference source and traces to explain the first divergence before each correction. Never select behavior through fixture identity, topology fingerprints, fitted counts, or captured mesh tables. The existing September investigation records history, not current acceptance.

- [x] Read `AGENTS.md`; confirm the checkout begins clean at `903160b`, package `0.0.33`.
- [x] Load both requested model groups in the browser.
- [x] Record both complete browser galleries against the first frozen source checkpoint.
- [ ] Finish repository source-suite verification against the final source state.
- [ ] Trace the remaining PCB mismatches from reference boundary construction through range sampling and triangulation. Add failing reference-output regressions before corrections.
- [ ] Trace AP203 discrepancies independently, including reference shared-edge discretization and healing.
- [ ] Investigate live fixed-budget B-spline paths and replace encountered shortcuts with structural reference algorithms.
- [ ] Run focused regressions, `npm run test:src`, and `npm test` as required by affected surfaces.
- [ ] Reload both full galleries against settled source, inspect repaired models, and retain screenshots and exact residual differences.

Initial observations: SOT-23 has 254 paired faces and zero face-summary mismatches. The first PCB pass identifies A14AB4P with 59 geometry, 58 boundary, and 35 span mismatches. Partial AP203 output identifies differences in 1797609in, bracket1-part, and daratech. These observations do not establish strict coordinate, normal, or triangle-graph parity.

## Obsolete mixed direct B-spline fallback audit

Removed `small-mixed-line-direct-bspline-patches.mjs`, `two-rail-direct-bspline-strips.mjs`, their barrel exports and late dispatcher calls, and the now-unused `two-rail-interior-uvs.mjs`. These fallback paths selected fixed boundary/interior counts using exact edge/pole combinations, literal curve-order strings, normalized position bands, and sampled boundary counts. Their synthetic interior fill and target slicing could not represent reference node insertion.

The production dispatcher already attempts reference range control and the generic mixed-trim replay before these paths. Fresh sampler traces show the six tested six-edge direct trims use the generic mixed replay; all six tested capacitor strip faces and all four tested five-edge trims use reference range control. The obsolete fallbacks are not used for those existing regressions. Removing them also prevents their artificial allocation rules from activating on an otherwise unhandled wire.

NURBS meshing first generates surface nodes, then inserts them and refines the triangulation. It inserts the generated range-node batch after classifier filtering, then inserts geometric deflection candidates for at most eleven passes. It does not derive an interior quota from edge counts, pole counts, row position, or shape-center offsets.

The exact four-edge circle/spline classifier remaining in `compact-direct-bspline-patches.mjs` still gates shared-cylinder donor selection. It does not prescribe an output node count, but requires a later reference-derived audit of those shared-edge owner rules. Removed the separate reference-range path's perimeter-, seed-, pole-, and aspect-derived insertion caps as well. The shared reference eleven-pass control loop now receives complete candidate batches. A synthetic bilinear saddle at deflection `0.001` previously stopped at 132 nodes with 160 unresolved geometric candidates; without the cap it completes at 363 nodes / 720 triangles with no candidates remaining. The regression fails against the old cap and passes at both `0.001` and `0.0005`. This demonstrates geometric truncation rather than merely checking the budget constant.

Added a reference-output regression for six direct strip faces at default and absolute `0.002` deflection. It compares retained positions, exported triangulation normals, and oriented triangle connectivity. Both settings pass. Raw sampler normals are analytic; public mesh export recomputes indexed triangulation normals, so the test uses that same export stage before comparing reference output. Other reference-range structural routing and boundary classifiers remain outside this cap correction.

The old four-spline/high-pole selector was also unreachable through the direct sampler: its entire accepted set is handled by the earlier single-wire all-spline reference replay. Removed its boundary switches and dead 64-pass/fixed-diagonal refinement branch. Reference control continues to use the shared eleven-pass loop.

## Boundary-only extrusion meshing

Reference postprocessing after node insertion retains the constrained frontier when surface node generation returns no interior batch. The JavaScript dense extrusion sampler incorrectly returned early unless both interior parameter lists contained two entries, discarding independently discretized edge polygons. Removing that rejection changes the first differing A14AB4P extrusion from 10 to the reference 15 nodes; its complete 448-face summary audit then reports zero differences. Twelve complete rendered face graphs across default, coarse, and fine settings agree with checked-in WASM (positions within `1e-9`, normals within `1e-7`, oriented triangle multiplicity preserved).

The neighboring extrusion dispatch also contained fixed 12-node/14-triangle and five-node sliver graphs, plus compact/short fallbacks selected by exact pole layouts and boundary counts. A new fine-deflection regression failed with 12 versus 26 retained nodes. Those paths and their unused module are removed; all trimmed spline extrusions now use the existing reference range/frontier/deflection replay. Default and fine rendered sliver regressions pass, as does the previous multi-face extrusion replay regression.

## Cylinder pcurve frontier

The strict audit found two shaded-node differences on 0603 face 24 despite equal counts, bounds, and gallery face summaries. Reference tracing confirmed the same XYZ points but a different diagonal. Replaying the stored pcurve chains in reference edge-node allocation order reproduces every reference point and triangle; rebuilding concatenated rails through XYZ projection does not. The boundary-rail cylinder path now uses the existing analytic-wire replay and cylinder classifier. The complete strict 0603 audit passes, including retained-node/normal multiplicity, unused nodes, metadata, hierarchy, and oriented connectivity. Three parameter variants pass the focused rendered-face regression.

## Circular torus wires

The first shaded-node divergence on the small circular blends occurred before Delaunay insertion: the rectangular sampler replaced the reference projected line pcurve's residual origin with an ideal constant UV row. A `5.55e-17` parameter change preserved the visible positions but changed cocircular diagonals and exported normals. Circular single-wire trims now use projected line construction semantics, the retained circle parameters, the healed U/V periods, the reference torus range splitter's U-major node batch, and the shared triangulation replay. The former rectangular row completion, side-column pruning, and bounded extra-node construction are removed. The implicit triangulation frontier is oriented with material on the left; the range splitter retains the original classifier traversal.

Torus evaluation computes reference sine/cosine coefficients and zeros coefficients within `10 * (majorRadius + minorRadius) * machine epsilon` before applying the support frame. Mirroring that operation order removes a one-ulp range-scale divergence. Curve projection and range-length accumulation now run in working units. For a small inch-based circular edge, applying the reference `1e-7` projection tolerance to document coordinates had incorrectly snapped its start to zero; transforming the curve and endpoint to working millimeters retains the reference near-seam parameter. Both retained range endpoints must reach the edge sampler so it does not reproject the end in document units.

Strict full-model audits pass for the two small circular-blend models, the six-mesh flat package, and the four-mesh angled package. Focused reference comparisons cover all torus faces in two sizes, the reversed-classifier connector, and an inch-based fitting at default and absolute `0.01` deflection, comparing positions, exported normals, and oriented triangle multiplicities. The connector's full totals again match reference at 6523 nodes / 7412 triangles; its remaining full-model strict differences are on cylinder faces, not the corrected torus faces.

The old `resolveToroidalRectangularRows` implementation initially remained live through a shared-edge donor. The follow-up below removes that donor lattice and its fitted selectors. Mixed circle/spline torus trims retain their earlier path and existing strict differences; this is not evidence of universal torus parity.

## Verification checkpoint

The first 88-model strict run was an **initial diagnostic snapshot**, loaded before the shared fixes settled: 19 models passed and 69 failed. It is retained at `/tmp/comparison-gallery-strict-snapshot.json`; its stale import failure and counts are not current acceptance results. The tool includes every model, including gallery entries marked as known-bad references.

The first consolidated source-suite run likewise overlapped the torus rewrite. Its captured failures include intermediate torus counts that were subsequently corrected and verified by fresh strict model audits. A new run against settled source is required before claiming integration success.

The repository-wide 1000-line check also fails on existing large modules. A read-only count of `HEAD:*.mjs` at the starting commit found 22 existing offenders. No size limit or reference comparison assertion was relaxed.

Current remaining investigations include mixed torus trims, shared torus edge donors still using fitted rectangular rows, multiwire direct-surface refinement selectors, and full-corpus retained-node/connectivity parity. Selected passing regressions are not a claim that the complete task is finished.

### Frozen integration checkpoint

The complete second audit covers all 88 models at default parameters: **36 pass / 52 fail**, with 26/34 PCB and 10/54 AP203 models passing. Every import succeeds, hierarchy is exact, and mesh names/colors match. Geometry, normals, connectivity and several face spans still differ. No graph search exhausted its limit. The source digest before and after this run is identical across 398 production files: `211f010cc1588bb793b63d52fbf32d66f52f2f5585df2bf15b9298189235212a`. Evidence is `/tmp/comparison-gallery-strict-final.json` and `/tmp/comparison-gallery-strict-final.source-integrity.json`; despite the temporary filename, this is a checkpoint, not final acceptance.

Both browser galleries finished at that checkpoint (68/68 PCB cards, 108/108 AP203 cards). PCB face summaries show only three SOP-8 wall differences. AP203 summaries retain jack, rear, BAPL and turbine differences; the broader audit additionally catches normal/connectivity differences hidden by those summaries. Gallery reference-issue labels do not exclude any models from the strict audit.

The 47 newly added regression checks pass at this checkpoint. The concurrent full `npm test` run exposes a real SOP-8 regression: three direct walls lose one node and two triangles each. Reference traces prove that preserving the already-retained shared-edge parameters restores the complete SOP-8 graph. Production work resumed after the frozen audit, so that still-running consolidated test command must not be described as a final unchanged-source acceptance run.

The next correction batch addresses retained edge parameter provenance, cylinder projection period arithmetic, first-placed shared-geometry ownership, circular planar wire amplification, revolution-derived cone range splitting, and requested output working units. Each correction follows a reference trace and failing regression; the complete task remains open.

### Raw circular-cylinder classifier coordinates

The connector's next strict divergence was on two half-cylinder faces. Reference classifier coordinates and range scales already matched, but the ruled-strip route rebuilt the boundary rails and changed 16 and 20 triangles. The generic circular wire route also moved an already healed interval across the U seam, then added and subtracted `2π` during allocation. Eleven U values changed by one or more ulps. Circular line/circle cylinder wires now use the reference classifier traversal, frontier links, and original healed UVs through allocation and replay. This follows mesh boundary repair and cylindrical parameter subdivision, rather than half-circle, connector-owner, or quarter-cylinder selectors.

The two repaired connector faces pass reference positions, rendered normals and oriented connectivity at default and absolute `0.01` deflection. Seven focused cylinder checks also cover separate circles, period shifts, composite frontiers and multiwire shared edges. The complete connector totals remain equal, but other planar faces still have strict graph/normal differences. The first full-model result after this correction is `/tmp/comparison-ck-circular-cylinder-fix-strict.json`.

### Curve-bounded angular transfer and holed-cylinder metric

Only the AP203 gear model in the current galleries declares `CURVE_BOUNDED_SURFACE`. Four of its holed cylinders used the fitted `1.15`/`1.6` metric. Reference curve-bounded surface transfer instead translates composite boundary curves into an ordinary face; wire orientation correction repairs outer/hole winding before endpoint ownership is allocated. Reference cylinder range splitting supplies the metric directly: cylindrical parameter scaling uses the angular step divided by the larger of the measured V length and the V span and a V delta of one.

The first input divergence preceded that metric. Angular trims used a magnitude guess and `Math.PI / 180`, while the document declares the conversion factor `0.01745329251994`. Synthetic edges also discarded their translated trim interval. Angular trim transfer now uses the declared plane-angle factor, and synthetic curved edges retain the increasing translated parameter range independently of healed endpoints. The holed-cylinder sampler builds and orients the projected reference wires before ownership allocation, then uses the cylinder range and shared constrained frontier replay. The fitted metric and its shape-level deflection setting are removed.

All four affected faces match reference retained positions, normals and oriented triangle multiplicity at default parameters, absolute `0.05`/angular `0.4`, and requested foot output. An additional trim test covers small angular values, truncated degree factors, radians, and endpoint movement. This does not establish complete gear parity: other planar/torus faces retain strict differences. The separate single-wire two-rail curve-budget selector remains untraced and is not part of this correction.

### Exact working UV provenance

Reference projected line pcurves evaluate in the transferred working unit. Converting their V coordinates into document units and back changed an upper cylinder bound from `0.027846962905526948` to `0.027846962905526945`, which changed a cocircular diagonal without changing exported float positions. A UV provenance contract now retains the original working coordinates and scale alongside document UVs. Wire ordering, endpoint ownership, cylinder period repair, registry allocation, structured replay, and holed-domain copies retain that provenance. Reference range and predicate coordinates consume it directly; ordinary document UVs remain available for geometry evaluation. Modified UVs and mismatched unit scales invalidate the retained value.

The eight complete output-unit regressions now pass for centimeter, meter, inch and foot output on two different circular-cylinder models. The focused 23-test batch also covers torus wires, seam repair, composite cylinders, curve-bounded holes and angular transfer; after finishing holed-domain copies, the additional 12-test batch and the gear foot variant pass. Evidence is `/tmp/comparison-reference-uv-and-circular-final.log`, `/tmp/comparison-reference-uv-holed-final.log`, and `/tmp/comparison-gear-working-unit-final.log`. A new unchanged-source complete suite and gallery audit remain required after the other agents' correction batch settles.

### Shared torus circle polygons

The remaining thick-side donor selected an entire fitted torus row lattice from radius ratio, owner combinations, row counts and sample counts, then used its columns as shared cylinder edge points. It was live on four edges each in the ISO machining and smaller machined-part models, plus 62 edges in the rear assembly. Reference edge traces show a different construction: curve tessellation setup discretizes the original 3D circle with tangential deflection sampling. Surface-node rows do not supply the topological edge polygon. On the first traced edge the old donor displaced positions by up to `8.56e-8` working millimeters; direct circle sampling at retained parameters agrees within `5e-13` millimeters, and is bit-exact on the second model.

The torus/cylinder donor now publishes the existing reference 3D edge sampler without the thickness, row or owner-layout selectors. The unused rectangular lattice, its quota/grid/pruning switches, and the row-alignment module are removed (over 3000 lines). New rendered-face comparisons failed on the old donor's position multiset and pass for eight cylinder owners at default and absolute `0.03`/angular `0.4`; fourteen neighboring circular and output-unit checks also pass. Evidence is `/tmp/comparison-torus-donor-inventory.json`, `/tmp/comparison-torus-donor-compare.json`, `/tmp/comparison-torus-donor-raw-compare.json`, `/tmp/comparison-torus-donor-red.log`, `/tmp/comparison-torus-donor-green.log`, and `/tmp/comparison-torus-donor-varied.log`. Separate torus-face graph residuals remain on one face in each of those two models and are not hidden by the cylinder-owner regression.

### Strict periodic ranges and nonperiodic point evaluation

Compiled-reference tests exposed two further range exceptions: analytic extrusions allowed a `1e-12` surplus beyond their period, and geometrically closed nonperiodic B-splines wrapped near-endpoint samples across the seam. Parameter range update compares discrete and geometric spans strictly, while periodic surface parameter wrapping checks the periodic flags only. Both exceptions are removed. The six reference range tests and the periodic-chain, exact-working-UV and output-unit neighbors pass (16 checks total), including adjacent floating-point values and sampled nonperiodic end-polynomial extrapolation. Evidence is `/tmp/comparison-reference-range-exceptions-red.log` and `/tmp/comparison-reference-range-exceptions-green.log`.

### Annular B-spline shared-edge refinement

The annular override producer inserted a quota derived from rail/average control-polygon length, ranked repeated-knot candidates, and admitted a fitted `0.98` deflection window. At default settings its two public faces happened to match reference; varied parameters exposed the error. Absolute `0.02`/angular `0.6` produced 409/694 instead of 406/689 nodes/triangles, while absolute `0.006`/angular `0.37` produced 1665/3108 instead of 1671/3118. Reference pcurve deflection refinement visits every nonplanar owning pcurve and recursively inserts every geometrically required midpoint after the original tangential walk. It does not rank or truncate knot candidates.

Removing the dedicated annular donor lets the existing general shared analytic/B-spline edge pipeline perform that reference owner refinement and retain each parameter. The obsolete late annular sampler and its unused interior-budget formulas are removed as well. Both complete public face graphs pass at default, both varied deflections and requested foot output. The old internal count-only regression built a global all-part budget (`0.008641497642316327`) but expected the public free-shape budget (`0.008314497642316327`); it now compares the actual public rendered faces to reference, including connectivity and normals. Default public mesh totals stay unchanged. Evidence is `/tmp/comparison-smd-reference-public-trace.json`, `/tmp/comparison-smd-annular-reference-red.log`, `/tmp/comparison-smd-annular-reference-green.log`, and `/tmp/comparison-smd-annular-public-default-green.log`.

### Elliptical cylinder trim parameters

Six cylinder faces with ellipse trims retained reference XYZ polygons but selected different diagonals. The first divergence was in the generated stored pcurve: curve projection onto a surface uses 23 projection points, computes the parameter step once before multiplication, repairs periodic samples, and recenters the projected array before 2D B-spline interpolation. Translating the interpolated poles instead changes their low bits. The generic ellipse-cylinder projector now follows that sequence and reuses the reference Lagrange tangent and band interpolation implementation. It projects in working units and retains exact working pcurves for requested output units. All four newly traced fine-mesh ellipse pcurves have bit-exact reference knots and poles.

The original ellipse tessellation parameters also survive shared-edge position copies. Edge discretization evaluates stored pcurves at those parameters; recovering them from otherwise identical XYZ changed UVs by several ulps. A validated parameter provenance map supplies the original value without changing the public point representation. Ellipse-trimmed cylinders now enter the ordinary reference analytic-wire classifier, range and constrained replay alongside line/circle wires. The former projector's radius-ratio admission gate, dense solve and approximate endpoint derivatives are removed.

The rendered-face regression compares retained positions, normals and oriented connectivity for six faces spanning different cylinder axes, radii and mixed circle/ellipse boundaries at default, absolute `0.006`/angular `0.37`, and requested foot output. The complete 28-mesh model passes strict comparison for all three settings. Focused evidence is `/tmp/comparison-wrfpc-ellipse-reference-red.log`, `/tmp/comparison-wrfpc-ellipse-period-red.log`, `/tmp/comparison-wrfpc-ellipse-period-recenter.log`, `/tmp/comparison-wrfpc-fine-edge-reference.json`, and `/tmp/comparison-wrfpc-final-full.json`. The 13 neighboring circular-cylinder, projected-wire, period, parameter-provenance and output-unit checks pass (`/tmp/comparison-ellipse-reference-final-neighbors.log`). A fresh complete integration suite and gallery audit remain required after all concurrent corrections settle.

### Third PCB diagnostic checkpoint

The refreshed complete PCB audit passes 33 of 34 models against checked-in WASM (`/tmp/comparison-pcb-third-batch-diagnostic.json` in the local task evidence). This includes full LQFP, RVE5.4, SMD, SOP, ESP and WR models after reference pcurve, winding and replay fixes. CK remains under investigation. This was a diagnostic run during ongoing source changes, not a frozen final acceptance run. AP203 still has substantial residual differences and the complete repository suites must be rerun against settled source.

Additional bounded proof: reference cylinder range arithmetic restores the complete Doghouse graph in default and foot units, and three rigidly placed face variants pass. Reference curved-surface bounding avoids an invalid union with conservative 3D edge boxes; three rational-rail cone boxes and all six direct-cone mesh variants now pass reference checks.

### Direct B-spline dispatch and control consolidation

The mesher uses NURBS parameter subdivision with deflection-controlled Delaunay refinement for every B-spline support. The remaining direct-face sampler instead selected fallback behavior from edge and control-pole counts, selected replay flags from four-line/two-line/all-spline patterns, preserved exactly seven seeds above a 62-node frontier, and used a geometric-mean interior threshold for reversed strips. The all-line/B-spline single-wire dispatch already bypassed most of those advertised controls. The live fallback in the rear assembly consisted of 27 circular-trim faces. Its sampled geometry is now passed through the same supported reference wire, range and control replay; these fitted dispatch and control branches and their obsolete face-wide collector are removed.

A periodic reference control initially regressed under generic replay. Its first allocation divergence was earlier: the ordinary loop sampler omitted a closed circle's repeated terminal point, then the pcurve sampler interpreted the last interior point as the curve endpoint. Restoring both topological endpoint parameters before pcurve evaluation preserves the reference penultimate nodes. The periodic control now matches reference positions, normals and graph at absolute deflections `0.01`, `0.07`, `0.15`, and `0.035` with varied angular tolerances. A new public-entry regression also covers two mixed circular/spline trims, including a rigid placement. Existing synthetic multiwire and mixed-direct/saddle controls pass. The complete rear assembly keeps every prior mesh's node and triangle totals; concurrent shared corrections prevent attributing all normal improvements to this consolidation.

A second periodic trim exposed a curve-projection error at absolute `0.01`/angular `0.7`: generic replay initially emitted 849/1632 nodes/triangles versus reference 853/1640; the old fitted path emitted 854/1642 and already had geometry/graph differences. Reference and source seam projection first diverged at the eighth sample from its lower end. The iso curve's 17 poles, knots, periodic flag and target point were bit-exact. The compiled `TraceBSplineCurveProjection` oracle isolated the cause to the root collector: reference scalar root search appends the exact upper domain endpoint after testing its final grid value, whereas JavaScript appended the repeated-addition grid parameter. Preserving that exact endpoint restores reference selection of the zero-period minimum and makes the public fine-control geometry/normal/graph regression pass. Evidence is `/tmp/comparison-direct-jack2934-reference-iso-root.json`, `/tmp/comparison-direct-jack2934-project-reference.log`, `/tmp/comparison-direct-jack2934-iso-compare.json`, and `/tmp/comparison-direct-generic-after-periodic-curve-root.log`.

The old exported boundary diagnostic builders still retain their prior paths. They require independent reference replacement and test migration; removing the sampler's fitted branches does not remove those remaining dependencies. No fitted rule was restored to conceal these gaps. The obsolete extrusion-period assertion in the structured replay neighbors now compares directly with the compiled reference range splitter, preserving its strict period clipping.

The generic wire replay and multiwire dispatch also rejected valid wires containing one closed analytic edge before constructing their stored pcurve. Reference meshing orders retained edge polygons and imposes no two-edge minimum: one periodic edge supplies a complete frontier. Removing the artificial minimum restores a generated B-spline annulus from 78/70 nodes/triangles to reference 52/52 with exact base geometry and connectivity. Ten reference public-entry controls cover a disk, concentric and eccentric annuli, multiple holes, linear and quadratic supports, two tessellation budgets, rigid placements, and a tolerated topology vertex offset. Five existing multiwire, surface-closure and shared-wire-healing controls also pass.

The live periodic direct B-spline shared-rail donor is removed. Its circle/seam/circle/seam selector and independent synthetic owner pcurves duplicated the generic retained-circle owner refinement. Original-pass diagnostics show that 3D edge sampling stores topology vertices at both curve endpoints, including closed edges. The ordinary closed-circle sampler instead re-evaluated its initial vertex; it now retains the topology coordinate and exact parameter. The donor additionally used an `atan2` start offset where reference analytic extrema retain zero. A frozen whole-model comparison shows identical node counts, normals, triangle indices and Float32 positions after removal; some Float64 position components change by at most `1.42e-14`. Existing reference comparison tolerances remain unchanged. Original owner diagnostics verify all retained parameters and positioned points of both traced rails against reference. Four reduced shared-owner controls at varied budgets and placements retain their pre-existing reference residuals; complete reference acceptance for those other residuals is still outstanding.

The early complex B-spline dispatch no longer selects its algorithm from cubic degrees, four control rows, seven columns, or exact spline/analytic trim counts. The mesher uses NURBS range splitting and deflection control for every B-spline support. Supported single-wire complex faces now enter that shared replay directly; unsupported fallback paths remain available. Eight reference graph controls cover rational mixed circular/spline trims, pure-spline trims with different pole layouts, a mixed line/circle/spline trim, two meshing budgets, and a rigid placement. A generated planar complex-encoded cap with three circular arcs and one rational spline also matches reference positions, normals and graph exactly. This removes redundant fitted dispatch order without claiming the remaining fallback algorithms have been fully audited.

### Retained torus owner pcurves for reference edge validation

Reference edge validation evaluates the retained owner pcurve at the same parameter as the 3D curve. Reprojecting each 3D validation point loses the pcurve's interpolation and healing history. A new pure context reconstructs torus pcurves before tessellation, in source wire order, using the immediately preceding curve's two raw projection endpoints. Cubic and circular descriptors retain immutable raw endpoint provenance independently of debug tracing; retained edge trim intervals remain separate from the full B-spline domain.

The context applies periodic wire shift correction and the shared reference missing-seam endpoint selector, preserving successive coefficient translations by the original angular period and the healed support period. Its wire bounds follow face UV bounds and `curve bounding box calculation(...,20,true)`, including C2 partitions and the reference coordinate-extremum search. Projection-cache comparisons and 3D validation inputs use working units. No mesh budget enters the context.

All 13 owner pcurves in the traced control match reference coefficients exactly. All eight B-spline owner pcurves also match 33 reference UV probes under a translation and an axis-permuted placement. Trimmed-domain, raw-cache immutability, and six structurally varied missing-seam selector controls pass. Integration into the generic same-parameter validator reproduces the reference edge tolerance `0.00022078381342383713` bit-exactly. These checks establish this owner-pcurve lifecycle; complete gallery acceptance remains a separate integration check.

### Reference trace checkpoint on 19 October

Two complete strict PCB audits now pass all 34 models after the placed-cone metric, retained cylinder pcurve domain, complementary cylinder dispatch, and torus frontier/bounds corrections. The later audit includes the custom-budget mixed spline/circle cylinder cleanup and all remaining reference torus allocation changes. Strict audits retain unused nodes and coincident multiplicity and compare metadata, hierarchy, face ownership, positions, normals and oriented connectivity. They do not establish bitwise equality of all Float64 components or every possible meshing parameter.

A subsequent frozen 54-model AP203 checkpoint passes 23 models; new focused and whole-model checks after that checkpoint also pass Bernetl, Calo and the entire 53711 model (all 46 faces at default, custom absolute/angular settings, and foot output). The shared face-wide B-spline UV registry now reproduces reference merging across wires, with code-owned warped near-touching-hole controls. Remaining difficult NURBS frontier repair, periodic cylinder composition, spline projection and other analytic paths are still being traced. A new immutable source checkpoint is being audited over both complete folders. Source-suite verification is running, and the final consolidated suite remains required after integration settles.

The faceted multiwire, retained owner tolerance, reference cylinder wire order, working-unit line intervals, planar ellipse, conical pcurve, torus frontier and B-spline registry changes have separate scoped reference-source notes in this directory. None of these checkpoints means the full requested parity goal is complete.

The complex two-row strip's remaining four-spline/two-pole-row zipper fallback is removed. Supported strips use the ordinary retained-pcurve NURBS replay instead of a prescribed triangle sequence. Existing annular shared-rail, complex dispatch and multiwire controls pass after deletion (four tests); no target node or triangle count is substituted.

A complex holed support exposes a further projection difference before replacing its old private replay. Its reference Newton surface projection iterations, generated iso poles, and initial global curve extremum are bit-exact. The first difference is curve projection solver’s local curve fallback: local curve distance search restricts scalar root solver/nonlinear system solver to the containing C2 interval, so the reference quarter-interval step limit changes the final low bits. The former JavaScript helper used unconstrained ordinary Newton. The shared scalar solver now follows the reference C2 interval and neighboring-knot lifecycle, evaluates its residual through first derivative, and evaluates the derivative independently through second derivative. Fourteen polynomial/rational synthetic projection controls compare exact retained parameters and XYZ with the compiled reference oracle; projection/root and complex/multiwire neighbors pass. Evidence is `/tmp/comparison-complex-holed-4849-projection-original.log`, `/tmp/comparison-bspline-reference-local-root-red.log`, `/tmp/comparison-bspline-reference-local-root-green.log`, and `/tmp/comparison-bspline-reference-local-root-neighbors.log`.

This bounded projection correction does not establish complete holed-support parity: one finer replay still retains one extra vertex and two triangles, and the private holed fallback therefore remains under reference-first investigation. A broader generated projection sweep also retains low-bit residuals outside the new exact controls. No tolerance or fitted quota was added to conceal either gap.

The holed replay's remaining first divergence is now resolved. Reference point-to-surface projection recomputes the selected extrema distance through direct surface evaluation before comparing a Newton candidate. The stored point-to-surface extrema distance came from its second derivative point and can differ by rounding. Reusing that stale distance incorrectly accepted a Newton UV even though reference retained the original, bit-exact extrema root. Recomputing the distance restores the original pcurve endpoints and the finer holed trim's reference 670 nodes and 1,190 triangles with equal geometry, normals and graph.

The private complex-holed sampler and its duplicated boundary merging, range filtering, triangulation and refinement helpers are removed. Supported B-spline trims now enter the shared reference wire/range/control replay before fallback allocation. Twelve strict public-entry controls pass across quadratic and cubic rational supports, differently segmented outer and hole wires, two meshing budgets, and an axis-permuted translated placement. This supersedes the specific one-extra-node gap described above; the broader generated scalar projection sweep's other low-bit residuals remain independently untraced.

The obsolete torus interior-U quartile blend and thin-radius boundary-density selector have no remaining callers and are deleted with their reexports. Eight torus boundary/range neighbors pass. The distinct mixed-corner exact-edge-combination fallback remains reachable and still requires an independent reference trace. A settled whole-model default check after the holed correction retains the prior 9,287/15,702 source nodes/triangles versus reference 9,193/15,514 and the same 684 unmatched nodes; those other model residuals are not claimed resolved by the reduced controls.

### Mixed torus owner pcurves and reference allocation

The mixed torus corner and rectangle dispatches now use the same retained-pcurve wire,
toroidal range subdivision and constrained Delaunay path. Removed the exact four-edge/three-circle/
one-spline selector, geometric top/left/bottom/right allocation, explicit frontier triangle
layouts and the mixed-rectangle target-count/refinement-budget fallbacks. A five-edge trim
with three spline rails exercises the replacement alongside four-edge mirrored trims.

The first reference difference was frontier allocation: the former corner builder assigned
geometric edge roles, while wire registration runs wire ordering
on the forward working wire and mesh initialization allocates curve polygons
in that order. The generic analytic allocator now runs that same order resolution for
retained torus pcurves. Projection and topology repair coefficient translations also follow the
working wire; the context still exposes source-bound occurrences to its callers.

Translated trims additionally required the reference line fitting endpoint lifecycle.
Projected line construction repairs four periodic probes and assigns
the recomputation flag for U, then V. The pcurve fit retains the repaired endpoint values only when
the final flag is false. Reprojecting every endpoint, or treating an uncached projection as
a cache hit, changes interpolated poles by ULPs and changes later Delaunay ties.

The remaining original-import difference was in the shared-circle donor: it reevaluated
an ideal torus iso curve and discarded the original circle parameters. Shared owners now
receive the original 3D edge polygon with its parameter provenance. Reference owner polygon
parameters compare exactly through this path. Mesh generation binds every registered
frontier slot, then only referenced interior slots; the torus sampler now uses the existing
serializer contract for that retention policy, so rejected surface candidates are not
published as unused interior vertices.

Verification includes twelve strict geometry/normal/oriented-graph comparisons across three
trim structures, two placements and two budgets; six exact reference owner-pcurve comparisons;
and the four original shared-owner component corners. Their original reference classifier,
curve-order frontier graph, every surface insertion/rejection outcome, final graph and public
rendered output are tested directly. These replace diagnostic tests that remeshed reference
selected-face subsets while reconstructing source settings without shared owners, or attempted
to recover stored UVs by inverse-projecting the output XYZ. The neighboring context,
missing-seam, full-period, constant-V, circle-period and revolution controls remain covered.

A separate reduced-only default-budget precision gap is recorded rather than fitted away:
source bounding-box extrema can differ from reference by about 1e-15, changing an automatically
derived deflection by about 2.5e-18. An off-curve circle endpoint can also require
point-to-curve projection's analytic curve evaluation fallback after its snapped extremum exceeds the transfer
precision. Neither a tuned tolerance nor a model selector was added for those investigations.

### Control and replay module boundaries

The deflection-control implementation is split into iteration orchestration
(`refinement-control-loop.mjs`), candidate registration/live insertion
(`control-node-insertion.mjs`), and the remaining helpers in `orchestrator.mjs`.
Boundary replay now imports the reference projection heap, triangle utilities and mutable
circle-cell selector from dedicated modules. Existing import paths reexport the same APIs.
The extraction preserved all 55 original top-level function bodies and passed the same
24 control-retry, reference heap, link-storage, polygon precision, working-UV and B-spline
control guards before and after the split.

This size change does not validate the remaining structured diagonal overrides.
Their bodies remain in the original orchestrator instead of being moved into a nominally
reference helper. The literal `rising_full` caller in `trimmed-bspline-uv-grids.mjs` and the
unused-looking cap/column modes require their own reference-first call-graph and triangulation
investigation before deletion or replacement.
