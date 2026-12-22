# Spherical pole frontier winding

The strict PCB audit found two remaining LQFP spherical faces with matching positions, normals, node counts and triangle counts, but one triangle per face had the opposite orientation. The reduced public-face regressions reproduce the discrepancy independently at the original absolute deflection and a varied angular/linear budget.

Reference retains separate UV nodes at a pole even when their stored XYZ positions coincide. Base triangulation exports its UV-domain triangles and the face writer applies the face's orientation. A local 3D cross-product test cannot determine winding for the triangle joining these coincident pole nodes: its cross product is exactly zero. The JavaScript spherical-triangle sampler had used that local-normal test and therefore missed the reversed face orientation for the degenerate triangle.

The sampler now derives orientation from its parametric triangulation and applies the face orientation, using the same reference parametric sample contract as other periodic surfaces. There are no pole counts, model identifiers or fixed triangle indices in this rule.

The new two-face/two-budget strict regression passes. Five existing spherical reference graph tests also pass, covering other pole fans, placed circular trims and periodic spherical wires at default and varied deflection. Full-gallery acceptance remains separate.
