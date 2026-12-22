# Reference B-spline transfer and wire control

The B-spline importer now shares the reference transfer, healed-wire, range-node, and deflection-control sequence for mixed and pure single-wire surfaces. The unchanged distribution WASM remains the public-output reference; selected diagnostics from the reference source expose the intermediate pcurves and triangulator state.

## Reference rules

- 2D trimmed curve construction retains a B-spline basis without applying the enclosing trim or sense. Edge projection reverses its direction only when projected endpoints match the opposite natural parameter ends. The pcurve validator then checks the transferred parameter span and endpoint distances before accepting that stored pcurve.
- Curve projection onto a surface tests an endpoint line against C1 normals or the reference C0 distance fallback. A C0 support is not, by itself, a reason to reject the line. Its endpoint cache retains reference corner visitation order. A validated supplied pcurve takes priority over this generated-line probe; rebuilding that retained curve changes its UVs and can alter triangulation diagonals.
- Wire gap repair selects pcurve bending, vertex-tolerance increase, or a generated degenerate edge from measured 3D tolerances and surface resolution. Generated gap edges preserve both UV endpoints even when their topological 3D vertex is shared. An accepted line-pcurve bend converts the trimmed line to a degree-one B-spline; subsequent samples evaluate its changed poles, instead of moving only the sampled endpoints.
- Meshing allocates mesh boundary nodes in edge-polygon order and retains explicit oriented frontier links. The classifier wire supplies the trim domain independently of that allocation order. Range nodes and deflection-control candidates enter the same live Watson triangulator.
- Face deflection is raised to twice the largest healed edge or vertex tolerance when needed. The requested minimum curve size retains the original meshing value.

## Removed fitted behavior

The old complex-face replay tried raw stored pcurves before the transferred wire, reconstructed a collapsed corner from a specific pole-net and edge-count shape, snapped near-boundary UVs, selected triangle diagonals, and imposed insertion budgets derived from boundary and pole counts. It also tightened a narrow-patch deflection by `0.85` and appended a fixed residual batch. Those helpers and the standalone compact three-row residual module have been removed. The shared replay continues until reference deflection control has no candidate to insert.

## Verification and limits

The public reference comparison in `reference-lacking-pcurve-edges.test.mjs` (`79b3499ecd01:test/src/mesh/reference-lacking-pcurve-edges.test.mjs`) checks complete oriented triangle multisets for a retained mixed pcurve, a pure B-spline trim, and a trim with four generated gap edges. The mixed-pcurve and pure-trim regressions failed with the old selection and replay paths and pass with the shared reference sequence. The gap-edge case reproduces all 361 nodes and 674 triangles, including connectivity, from the unchanged WASM output. Separate C0 and stored-pcurve tests exercise accepted and rejected transferred curves.

The full public AP203 part retains matching counts, hierarchy, colors, bounds, and all 21 gallery face summaries. Its oriented triangle-key differences decreased from 1,016 to 78 after retained-pcurve priority was corrected. A second public reference regression checks the rational face whose bent line previously left an extra control vertex: all 68 vertices and 111 triangles now match, including its complete oriented graph. Remaining cylindrical and planar connectivity differences are still under investigation; these focused results do not establish complete gallery or normal parity.
