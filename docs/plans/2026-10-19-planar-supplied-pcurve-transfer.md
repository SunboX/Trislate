# Planar supplied-pcurve transfer

Edge loop pcurve validation unconditionally removes supplied pcurves when the supporting surface is a plane. Pcurve construction then projects the authoritative three-dimensional edge curve. Supplied `PCURVE` records therefore must not exclude an edge from the generated planar wire replay.

The source sampler previously rejected every planar edge carrying a supplied pcurve. Mixed analytic single wires consequently used ear clipping, while holed wires and annuli used older fallback paths. Removing that rejection restores the existing generic reference projection, wire ordering, endpoint healing, curve-ordered node registration and Watson frontier algorithms.

Original-pass diagnostics for representative AP203 planar faces 3549, 4493, 4629, 5470, 7634, 8237, 11488 and 12574 contain exactly the positions exported by dist. For the sampled single-wire controls, the restored source allocation matches reference point order exactly; UV deviations range from zero to 1.4e-14. The fresh default public comparison then reports no remaining differences for the complete `teampart` model.

A minimal synthetic circle-and-line face contains deliberately contradictory supplied planar pcurves. Reference exports identical meshes with and without those pcurves. The regression compares complete source/reference positions, normals and oriented connectivity, including reversed face orientation and conversion-based input units. Additional controls exercise all 72 planar faces of the public model with default/custom deflections and inch output. The four focused planar suites pass 30 tests; the synthetic regression was also rerun after the final test-file cleanup (4 passing tests). Repository-wide verification remains with the coordinating task.
