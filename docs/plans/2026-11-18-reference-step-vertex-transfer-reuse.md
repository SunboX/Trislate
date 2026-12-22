# STEP vertex projection and edge measurements during topology repair

The STEP reader binds the converted 3D curve to its STEP definition. The edge builder projects the two vertices in basis order onto the 3D curve and retains their parameters on the edge. Wire healing and meshing can subsequently read that interval through 3D curve lookup.

The JavaScript topology, tolerance and meshing passes can each request the same transfer projection with a fresh settings map. One LQFP64 import made 270,408 B-spline vertex projection requests. The original settings maps missed 70,084 times across 5,856 distinct combinations of private curve, vertex coordinates, length scale and precision. M8 had 5,290 misses across 344 combinations, including 2,135 requests that reached the extrema solver.

Fresh serial STEP imports now retain each computed parameter for the current private input, descriptor owner, three exact vertex coordinates, scale and precision. A reused vertex array is checked against its current coordinates. Each requesting map still receives its full geometry key and has precedence when that key already exists. Detailed point and distance requests and curve-evaluation diagnostics use the ordinary projection path.

To estimate the smallest edge, the repair pass bounds each curve at the first, middle and last parameters of its retained interval. Face repair derives its wire precision from the smallest box diagonal. The JavaScript measurement retains the converted working curve and the squared diagonal for its last exact working interval. A changed interval or unit scale causes a fresh measurement. The transfer record belongs to the synchronous meshing operation.

The ownership regressions compare polynomial and rational spline measurements with the spatial coordinates recorded in the comparison build’s curve projection trace. They also compare projected parameters after changes to points, settings maps, working units and descriptor ownership. [Reference transfer regression tests](../../test/src/mesh/reference-step-parameter-key-ownership.test.mjs)

An instrumented repeat performed 5,856 numerical projections for LQFP64 and 344 for M8, including 139 M8 extrema searches. Topology repair evaluated 4,335 three-point boxes across 52,127 LQFP64 edge visits and 197 across 3,962 M8 edge visits. Both complete importer results passed a signed-zero-sensitive deep comparison against WASM.
