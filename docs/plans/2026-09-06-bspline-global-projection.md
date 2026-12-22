# B-spline closest-point selection

The general unseeded curve projector previously chose one point from a uniform 48-sample lattice and refined only that point. A nearly closed curve can have competing minima near both parameter ends. The closest coarse sample can belong to the farther refined minimum, causing a wrong trim interval even when Newton refinement itself converges accurately.

The curve projector compares all local minima of the point-to-curve distance. Its B-spline implementation in global curve distance search samples degree plus one points in each knot span and refines intervals around the competing extrema, including the end intervals.

The general JavaScript projector now samples each knot span, refines local distance minima and both endpoint neighborhoods, and compares the resulting distances. Seeded continuation solves retain their existing local behavior. The transfer-specific projector already implements the more detailed arithmetic for finding function roots; this change repairs callers that use the general closest-point API, including extrusion projection and planar topology classification.

`test/src/mesh/bspline-closest-point-reference-parity.test.mjs` constructs a code-owned cubic curve with competing endpoint minima and compares the selected parameter with actual reference transferred edge ranges. Both forward and reversed control-point orders failed before the fix and pass afterward. The hierarchy, planar splitting, and collapsed-surface control-insertion suites also pass. This is evidence for correct minimum selection, not a claim that every general projector iteration is bit-identical to the comparison build.
