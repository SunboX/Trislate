# Reference curved face support bounds

Shape bounding box expansion bounds a non-planar face through its restricted face surface adaptor and surface bounds. It unions face-owned 3D edge curve boxes only for planar faces. The JavaScript accumulator previously added conservative edge boxes even after constructing a non-planar surface box. A rational quadratic circular rail can have a conservative curve box extending outside the host surface, increasing relative meshing deflection.

The first divergence is reproduced by a code-owned cone with split rational rails: the surface box matches reference, but adding the second rail increases Y maximum from 2 to 2.158513268422511. Skipping face-owned curve accumulation once a curved surface box is available restores the reference reader's average box size 4.013818246910805 and the complete default mesh for that variant. Unsupported surface bounds retain their existing edge fallback.

Three translated, rotated and scaled code-owned cones compare every raw bound against reference diagnostics. All pass. Fifteen neighboring placed-bound, periodic-pcurve-hull, unit and B-spline control checks pass. The positive rotated cone's default mesh has a separate normal discrepancy under investigation; the corrected box itself matches reference.
