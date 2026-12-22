# STEP polyline transfer

The importer accepts a `POLYLINE` as the supporting 3D curve of an `EDGE_CURVE` and as a stored 2D curve in a `PCURVE`. Both the 3D and 2D conversions construct a clamped, nonperiodic degree-one B-spline. Every listed Cartesian point becomes a pole. The knots are the zero-based source-point indices, with multiplicity two at both ends and one in the interior. Equal consecutive poles retain their separate parameter intervals.

The JS transfer feeds this representation to the existing spline evaluation, edge parameter projection and meshing paths. A 3D curve follows the representation's length units. A stored 2D curve keeps the original surface parameters. Both constructors require at least two points with the dimension appropriate to their owner.

The focused test checks the transferred poles and knots as well as the complete output against the shipped WebAssembly build. It covers two-point and unequal-span curves, reversed poles, coincident consecutive poles and stored 2D curves on a periodic surface in two output units.
