# Mixed cylinder boundary triangulation

The cylinder fallback contained a literal nine-triangle graph for eleven points, a second fixed
graph expressed through four-point row indexes, and a dispatcher that sampled every circular
rail with three segments. These rules were removed together with their standalone module.

The mesher selects the ordinary cylinder range splitter and Delaunay
mesher by surface type and meshing settings. It has no separate five-edge or four-point-row
triangulation. The cylinder sampler scales the parameter domain using
the angular deflection step and measured V extent. The existing JavaScript constrained-cylinder
path reproduces that metric and inserts the retained boundary segments in reference frontier order.

The affected mixed boundaries now reach that generic path. Their line count no longer forces a
different row triangulation when a B-spline transition splits a side rail. Reference edge sampling
determines all retained point counts; no sample-count target replaces it.

A live diagnostic regression compares the production sampler against reference whole-shape output
for four mixed cylinder faces at default settings and half the angular deflection. It checks
retained vertices and the complete triangle-coordinate multiset at 1e-9 model-unit resolution,
independently of vertex allocation order. Both parameter sets pass. Existing cylinder nose count
coverage also passes. The repository-wide template guard no longer reports this removed module;
other concurrently investigated table occurrences are outside this scoped change.
