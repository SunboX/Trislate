# Periodic trim tolerance and boundary isocurve parity

The generated-pcurve tolerance scan must use the reference retained 3D edge interval. Sorting two angular endpoints loses the curve direction and can select the complementary arc. 3D edge parameter adjustment retains an increasing interval with periodic interval adjustment; `meshing-geometry-bounding-gap.mjs` now shares the existing periodic range resolver and honors explicit healed ranges first.

The reference trace for the two rounded NURBS faces in the bundled RVE sample retains a semicircle over `[pi, 2*pi]`. The previous tolerance scan used `[0, pi]`, measured geometry outside the owning surface, and assigned a false tolerance of approximately 4.15. The reference importer retains the base `1e-7` tolerance. The resulting public deficit was 1,054 vertices and 2,108 triangles. Correct curve ownership restores the reference counts without altering the deflection rule.

The full mesh comparison then exposed two earlier numerical differences:

- Isoparametric curve test chooses the best complete boundary pair, then verifies the entire interpolation lattice on that isocurve. It first checks identical source/iso parameters; otherwise seeded curve projection advances along the one-dimensional curve. The common analytic pcurve builder previously retained only endpoint iso results and projected interior points on the whole surface. The new shared boundary-iso helper preserves the fixed coordinate and reference continuation. Structured circle caps now use this same implementation.
- NURBS domain adjustment inherits parameter range update. Its initial parameter intervals therefore use the adjusted support range. The NURBS seed builder now calls the existing reference range helper instead of using raw classifier extrema. This clips an overlapping nonperiodic range outside the support, while preserving a trim that remains inside the support even one ULP from its boundary.

Reference pcurve poles and knots for the traced semicircle match exactly after the isocurve change. Both affected public faces match all retained positions within `1e-9`, normals within `1e-7`, and the complete oriented triangle graph at default and changed absolute/angular deflection. The public gallery comparison reports all 79 face spans, boundaries and geometry summaries equal. This scoped result does not claim that every other triangle or normal in the gallery is identical.

Regression coverage:

- `curve-tolerance-parameter-range.test.mjs`: forward/reverse semicircles, closed periodic intervals, explicit healed ranges, and NURBS range clipping without near-boundary snapping. A separate concurrent line-transfer fix adds reference non-unit line coverage in the same suite.
- archived periodic trim test (`79b3499ecd01:test/src/compat/periodic-trim-tolerance-reference-parity.test.mjs`): both affected public faces, two deflections, complete oriented graphs and point/normal comparisons against checked-in dist WASM.
- Existing structured-cap tests cover two samples, default/coarse/fine deflection and translated geometry; existing projection and mixed-cap suites cover the shared path.

Two historical internal-sampler count tests also used incompatible or unobservable reference details. The one-hole cap test used an aggregate all-parts budget, while the actual public free-shape import and reference both retain 63 nodes on every selected cap. The extrusion test counted unused intermediate endpoint nodes; reference public faces retain only referenced nodes. Both tests now compare actual reference public face counts, boundaries and geometry over their complete original face sets rather than prescribing intermediate allocations.
