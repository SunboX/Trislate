# Source bounds for placed STEP occurrences

The importer sends each transferred free shape to the mesher separately. For relative deflection, the mesher computes the bounding box in the selected working unit. Its gap expands all six extrema before the mean dimension sets the meshing budget. The JavaScript importer retains this box, the independent source gap and each representation's unplaced support.

The importer evaluates the secondary, source-coordinate placed extrema on demand when the original working box is finite. A later unsupported occurrence, an unsupported free shape or an incomplete working box causes it to complete the source fallback. Reading a scope's diagnostic source box produces the full placed extrema. Source-coordinate face traces retain occurrence order.

The source calculation uses the existing placement predicate and geometry evaluator with the original topology, transform and projection context. The regression exercises rotated repeated faces and auxiliary ellipse bounds in millimeters and inches, then introduces a distinct free shape with a scaled bilinear B-spline surface. It compares original working bounds, budgets and complete public mesh results.

A uniformly scaled STEP occurrence retains a 3D rotation, signed scale and translation. The importer computes bounds for planar patches from their transformed edges. Points and B-spline poles transform through the rotation, then the scale and translation. Directions normalize their rotated components and reverse for a negative scale. Conic radii acquire the absolute placement scale. A line adaptor evaluates its original edge parameters on the already placed line. These operations also apply to transferred auxiliary curves. The regressions cover growth, contraction and reflection, including a rotated auxiliary line and ellipse.

The regression checks the bounds used during free-shape traversal and triangulation in `test/src/mesh/reference-placed-source-fallback.test.mjs`.
