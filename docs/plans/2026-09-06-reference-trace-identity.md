# Reference trace identity and bounded diagnostics

Filtered STEP tracing must resolve the same transferred subshapes used by assembly meshing. Two reference
API/lifetime mismatches previously made requested face traces empty:

- Transferred root shape lookup reads recorded root results. Individual faces and edges
  are bound by shape registration in the transient process. The trace resolver now uses
  shape lookup by entity for those binders, as STEP assembly reader does.
- Import session clears binders in its destructor. A trace import now retains the work
  session until its diagnostics finish. Ordinary `ReadStepFile` retains its previous lifetime.

Output-face source IDs are resolved after ordinary serialization completes. This preserves the
lightweight first meshing pass. If shape healing binds a source face or edge to a compound of pieces,
the reverse resolver follows those same-type descendants. Distinct output faces can therefore report
the same source STEP face ID. Unrelated shell/solid ancestors are never substituted for face IDs.

A targeted meshing pass takes precedence over later cached serialization for its edge diagnostics.
Otherwise serialization can reuse the already-created edge polygons and overwrite real tangent-step
records with bounding-box-only records. `traceOnly` and ordinary traced output now preserve the same
targeted edge walk.

Output-face edge traces consistently resolve the selected output identity when recording pcurve
metadata and final UV samples. The same guard was already used when beginning an edge record;
using a source STEP ID later silently discarded those details whenever the two IDs differed.
A sparse-box regression checks every selected edge retains its pcurve and one UV per parameter.

New diagnostic controls are optional and preserve existing defaults:

- `recordControlNodeDecisions`, `recordSurfaceNodeReplay`, and `recordFrontierNodeReplay` can be
  disabled to bound per-node history storage. `recordControlIterationTriangulations` already existed.
- `recordControlIterationReplay: false` retains phase snapshots while skipping a full triangle copy
  after each insertion. `controlIterationIds` optionally restricts snapshots to selected iterations;
  neither option changes which iterations or insertions the reference mesher performs.
- `projectionPoints` selects 3D points for reference surface analysis and projected-chord logs;
  `projectionPointTolerance` defaults to 1e-8. The selector replaces embedded coordinate lists.
- `TraceDelaunayCircumcircle([[x, y], [x, y], [x, y]])` calls the compiled
  circumcircle construction and returns success, center, radius, and squared radius.
- `TraceStepTopology(bytes, params)` transfers the document without meshing and runs the same
  shell boundary analysis used by solid repair. It returns shell closure,
  source face IDs, and the actual free edges with source/owner IDs, endpoints, tolerances, and
  degeneration flags. A raw one-owner edge histogram is not equivalent to this reference analysis.
  Selected faces also expose placed and local analytic torus frames, circle edge frames, and
  their separate 3×4 reference occurrence transforms. Surface adaptors unwrap trimmed surfaces.
  Axes are returned directly without JavaScript normalization or geometric fitting.
  `params.faceIds` optionally includes each requested source face's transferred wires, edge source
  IDs, 3D curve ranges and line frames, and pcurve endpoints. Each wire contains both raw topology
  edge IDs and the connected edge walk. Split faces produce multiple records.
  `params.disableShapeProcessing: true` sets an explicitly empty reference shape-processing operation
  mask, allowing initial STEP transfer to be inspected independently of later healing.
- `TracePackedIntegerMap([{ operation: 'add' | 'remove' | 'resize' | 'clear', value }])` exposes
  reference integer-map iteration and bucket counts after arbitrary mutations. This allows checking
  packed-block insertion, removal, and rehash history independently of any particular mesh.
- `TraceBSplineSurfaceNewton({ surface, point, seedUv, precision })` constructs a reference B-spline
  from degrees, distinct knots, multiplicities, control points, optional weights, and periodicity.
  It invokes the existing Newton surface projection method and reports status, UV,
  projected point, and residual distance through the same cached adaptor used by the solver.
  Direct geometric evaluation is included separately because it can differ by a few ulps.
  The diagnostic calls the solver directly and omits the gap estimate because the solver leaves it unchanged.

Tests use a sparsely renumbered repository-owned box to distinguish STEP labels from model indices,
an existing public split-face fixture, arbitrary circumcircle inputs, and focused replay/log controls.
The checked-in `dist` WASM remains the unchanged final oracle. Diagnostic builds use the existing
CMake object/link workflow and a sibling output directory for verification before promotion.

The existing `tools/inspect-reference-step-trace.mjs` CLI exposes these bounded-history controls as
`--no-control-replay`, `--no-control-decisions`, `--no-surface-replay`, and `--no-frontier-replay`.
Add `--control-iterations=7,8` to retain selected iteration phases, or
`--no-control-triangulations` to omit iteration snapshots altogether. These flags reduce recorded
history while preserving the reference meshing inputs and final mesh.
