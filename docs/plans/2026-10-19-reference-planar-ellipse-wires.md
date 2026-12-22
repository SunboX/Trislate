# Reference planar ellipse wire replay

The planar pcurve factory already projects ellipses onto the plane, but its wire consumer previously rejected every ellipse edge. Such faces therefore fell through to ear clipping despite retaining the same reference boundary nodes. The consumer now evaluates stored ellipse pcurves at the authoritative parameters retained by edge discretization, preserving physical split metadata when supplied. Closed ellipses restore the terminal parameter omitted by a positions-only polygon ring before UV registration and endpoint healing.

A reversed closed-ellipse control exposed a second transfer-stage difference. Wire orientation correction creates a forward face containing the single wire and invokes outer boundary test. That uses signed wire area, reversing a negative-area wire before meshing. The single-wire consumer now performs the same check using the reference curve-sampling area helper shared with multiwire replay. The repaired face-bound orientation reaches reference node allocation; the original face orientation still determines rendered winding and normals.

`reference-planar-wire-area.mjs` is the existing multiwire area algorithm extracted without changing its arithmetic. Its point counts follow 2D curve sample count, intersection sample count, and curve sampling.

Strict public regressions compare positions, normals, and oriented connectivity at default/custom deflection and different output units. Code-owned complete ellipses vary radii, closure phase, rigid placement, and face sense. Neighbor checks cover faceted multiwire allocation, analytic pcurve projection, replacement circle edges, shared-edge healing, semicircular frontiers, and holed planar frontiers.
