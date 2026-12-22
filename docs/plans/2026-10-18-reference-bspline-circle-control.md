# Reference B-spline control and stored circle pcurves

The complex direct-spline path prescribed control budgets from boundary counts, selected pole and edge counts, and entered a separate triangulation mode. It has been removed. Supported trimmed B-spline faces now use the shared reference range splitter, constrained frontier and deflection-control replay, without prescribed output counts.

The first remaining divergence was earlier than triangulation. Open circular edges were refined by independently projecting each sampled XYZ endpoint onto the surface and averaging those UVs. Reference pcurve deflection refinement evaluates the retained pcurve at the interval parameters. Inverse projection can select another branch and inserts extra cuts. The circle sampler now uses the same retained analytic pcurve and parameter-aware reference splitter as the edge pipeline. It preserves the original 3D curve samples and evaluates only new split points through the pcurve.

The complete public RVE5.4 model passes the strict audit, including retained nodes, positions, normals and oriented connectivity. A regression checks the affected mesh groups at default settings and an absolute 0.003 linear / 0.4 angular budget. Six structurally varied neighboring PCB models also pass strict whole-model checks. These are bounded checks; full-gallery acceptance remains separate.
