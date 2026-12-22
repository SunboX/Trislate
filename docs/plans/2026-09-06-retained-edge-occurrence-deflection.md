# Retained edge occurrence deflection

Retaining a corrected topology access interval must not change the scope of its edge meshing settings. Reference meshing discretizes shared edges using the placed free shape's deflection, even when the face classifier uses a document-level setting.

The explicit B-spline interval branch and transferred planar-wire collector now use `resolveEdgeGateMeshingSettings`, just as retained circular and elliptical edges already did. The interval and topological endpoint coordinates remain independent, including edges whose retained curve endpoints are far from their vertices.

Reference tracing of a full closed B-spline interval established the first divergence: the source resampled at a document deflection of `0.008641497642316327`, producing its first parameter at `0.031078300915138066`; the reference placed shape used `0.008314497642316327` and parameter `0.03048461866594129`. Both transferred intervals were exactly `[0, 1]`, with zero endpoint deviation. Changing the range would have hidden the settings error.

The existing public closed-cap regression failed before this correction and now passes for all six source faces. It also checks complete local triangle connectivity against the unchanged distribution WASM. Seven retained-range and closed-transfer structural regressions pass, including reversed traversal, moved topology vertices, scalar reference projection, and transfer-driven degenerate-wire repair. The parent task runs the consolidated source suite after concurrent changes settle.
