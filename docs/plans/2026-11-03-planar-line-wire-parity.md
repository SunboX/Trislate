# Reference planar line-wire parity

Planar wires may touch or cross after STEP transfer. To determine wire orientation, the importer classifies the midpoint of each other wire's pcurve against a single-wire UV face classifier. A midpoint on a boundary must remain on the boundary; treating it as outside can cause a containing wire and its inner wire to be emitted as separate meshes.

The 2D polygon test classifies sample points after normalizing the UV bounds, then checks a tolerance box around the query. When that classifier is uncertain, or when the sampled bounds cannot define a polygon, the importer tests the analytic face directly. The JavaScript replay follows that path for retained line pcurves, including line adaptors created when an edge is split. It keeps the existing general-curve path for other pcurve types.

Wire repair intersects the bounded pcurves with separate endpoint tolerances for the two domains. For conics, the solver raises the geometric tolerance to the parameter tolerance and can recompute the parameter on one line when the other line snaps to an endpoint. The bounded-line replay retains those parameter values, endpoint positions and overlapping intervals for both the face classifier and planar wire healing. The two callers supply their own reference domain endpoint tolerances.

Regression tests compare complete reference and JavaScript results for oriented, rotated and near-touching planar wires, including shared boundaries and trimmed intersections. The classifier is also exercised with a zero-span polygon. All decisions depend on the transferred pcurves, ranges, orientation and reference tolerances, not model identity.
