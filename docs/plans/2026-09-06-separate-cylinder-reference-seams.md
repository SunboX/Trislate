# Separate circular cylinder wires

The cylinder sampler now obtains the missing seam from the transferred circle pcurves and discretizes each interval created by the seam cut. It supplies those retained UVs, positions, and oriented constraints to the shared reference Delaunay replay. The previous owner-type, edge-sense, half-turn, rail-count, and phased-row stitching choices have been removed.

The implementation follows these reference operations:

- Missing seam repair selects the endpoint closest to the natural seam, preferring an endpoint common to both wires. Nearest periodic offset chooses its equivalent parameter.
- Shell assembly splits the crossed circular pcurve. Edge range copy moves a split circle interval into its natural parameter period; the straight pcurve retains the corresponding shared parameterization translation.
- Curve tessellator halves the edge deflections and enforces four circle points. Circular arc sampling advances by repeated parameter addition and keeps the exact final parameter.
- The cylinder range metric includes the actual occurrence transform. Node registration uses the shared reference cylinder UV tolerances, and triangulation uses the shared Watson/frontier replay.

The initial separate-circle implementation has since been replaced by the general `reference-periodic-cylinder-wire-frontier.mjs`. See [the periodic wire composition update](2026-10-19-reference-periodic-cylinder-wire-frontier.md) for the current reference lifecycle and broader controls.

## Verification

The public reference WASM oracle and JavaScript importer agree on every retained geometric vertex (including duplicate seam multiplicity) and every oriented geometric triangle for the three affected angle1 cylinders. Five synthetic cases additionally cover translated/scaled/rotated geometry, arbitrary seam angles, a common natural seam, an antipodal common seam, and opposite face orientation. These six tests pass in `separate-circular-cylinder-reference-frontier.test.mjs`.

The existing five JACK closed-cylinder cases also match the complete oriented geometric graphs. Their old assertions compared raw numeric vertex IDs, which depend on allocation order; the assertions now compare the retained points, duplicate multiplicity, and winding-preserving geometric connectivity. The Nasty Cheese separate-circle shared-edge regression also passes. The obsolete axis-snapping helper and its implementation-only test were removed.

A fresh whole-model angle1 audit has matching hierarchy, counts (678 vertices, 660 triangles), all 15 face summaries, and exact Float32 position multisets. Nonplanar triangle differences fall from 426 to zero. There remain 32 planar triangle-key differences outside this change. Normals agree at 1e-6 quantization, but two repaired faces still have up to 3.8e-8 normal-vector differences, so this is not a claim of bit-exact rendering. Raw vertex and triangle allocation order is not yet identical.

The diagnostic missing-seam logger is now gated solely by the explicit shape-healing trace flag. It no longer runs unconditionally for toroidal faces or uses a cylinder wire-count selector. The diagnostic-only reference batch passed 17 focused checks; ordinary reference arithmetic and the checked-in `dist` oracle were unchanged.
