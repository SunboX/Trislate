# Planar spline wire discretization

Planar wires now obtain B-spline boundary points from the shared tangential-deflection and owning-pcurve sampler. The previous planar cap coordinates, 28-pole parameter arrays, line-length signatures, and fixed shoulder vertex budgets have been removed.

The curve tessellator first runs tangential deflection sampling with half the edge's linear and angular deflections, then checks each non-planar owner’s 2D pcurve for additional midpoint splits. Planar faces reuse that shared discretization. The JavaScript shared spline sampler already performs both stages; the former planar compatibility paths bypassed it.

The live diagnostic build confirms an additional shoulder split at the midpoint of the final retained parameter interval. Its owning B-spline surface produces a squared deflection of approximately `1.024821433957e-6`, above the reference `8.174946302348e-7` threshold. The split therefore follows the surface/pcurve criterion, independently of the number of poles or the wire's vertex count.

`planar-reference-edge-discretization.test.mjs` (`79b3499ecd01:test/src/mesh/planar-reference-edge-discretization.test.mjs`) compares the six affected planar boundaries against the public `dist` WASM importer at default, doubled, and quartered absolute deflection. Before the change, the frozen shoulder retained 31 vertices when the reference tessellator retained 28. A finer independent reference trace also confirmed adaptive cap spline and circle sampling. This verifies boundary geometry and parameter responsiveness; it does not establish complete importer or triangulation-order parity.
