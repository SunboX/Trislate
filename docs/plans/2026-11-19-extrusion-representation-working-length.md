# Working units of related extrusion profiles

The STEP reader determines the length and angle units of each transferred representation. It computes the length scale by dividing the representation’s millimetres per unit by the requested assembly unit size. For a linear extrusion, this scale applies to both the swept curve and its vector. Cartesian point conversion applies it directly to the original STEP coordinates before B-spline curve evaluation builds polynomial coefficients.

Rectangular extrusions in geometric sets retain the document-coordinate descriptor for source callers. When the owning representation uses a different length unit, they also retain the raw profile and trim converted directly into the selected working unit. Working bounds and triangulation consume this geometry, including after structured cloning. Every STEP read converts the dimensional trim limits using the extrusion vector and the owning representation's units.

The regression imports a point and related spline or ellipse from different representation contexts. It uses equivalent reference input with explicitly converted trim dimensions to check the surface mesh and assembly hierarchy under absolute and relative deflection, including cloned mesh jobs. [Working-length regression](../../test/src/compat/related-extrusion-working-length-reference-parity.test.mjs)
