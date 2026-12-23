# Shared B-spline edges on toroidal faces

A shared edge can have a different 2D curve (pcurve) on each incident face. During topology repair the projector visits toroidal trims in forward wire order. Each curve receives the preceding curve's endpoint projections, then wire repair shifts its coefficients by whole periods. The face records each B-spline occurrence in the shared edge replacement data. Mesh jobs can clone that record and edit their own coefficients independently. If an earlier edge replacement invalidates the projection, the affected face can reconstruct its current wire.

[The toroidal edge sampler](../../src/mesh/sampler/torus/trimmed-faces/periodic-latitude-band.mjs) checks the incident faces in order. For each interval it evaluates the stored pcurve at both ends, averages those two UV pairs and evaluates the transferred torus at all three locations. It computes the 3D chord, its midpoint deviation and the edge deflection limit in the requested working length unit. Reprojecting the edge independently can move a midpoint across the split threshold.

Shared-edge tests (`79b3499ecd01:test/src/mesh/reference-toroidal-bspline-owner-split.test.mjs`) cover three generated torus and cylinder trims, straight and cubic pcurves, cyclic placements and three length units. They compare the complete public result, the stored poles and knots, and the squared distances used for the initial split decisions.

The NIST FTC10 AP242 regression uses feet. Independent projection previously raised the squared midpoint deviation above the threshold. In an instrumented import, 36 face visits supplied the pcurves for 288 mesh reads in both serial and structured-cloned jobs.
