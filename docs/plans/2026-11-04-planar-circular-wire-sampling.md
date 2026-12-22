# Planar circular wire sampling cleanup

The planar boundary sampler previously selected a fixed seven-segment circular walk when a wire had particular numbers of lines and circular edges. Those counts did not follow a general geometry kernel sampling rule and could make the resulting polygon depend on the surrounding wire's composition rather than the actual edge discretization and settings.

The sampler now follows its existing general boundary path for these wires. Shared transferred polygons and their edge discretization remain available to all owning faces; otherwise the general structured boundary sampling handles the curve. No segment count is chosen from the number of neighboring edges.

A reference-backed regression exercises generated closed wires with different numbers and placements of circular corners, radii, rotations, and angular deflection settings. It compares the entire importer result, including retained positions, normals, triangles, and metadata, against the reference WASM result.
