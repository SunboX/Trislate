# Reference periodic owner settings

Shared circular edges can acquire replacement intervals when an adjacent periodic
face undergoes missing seam repair. The planar consumer must reconstruct
that owner's pcurves with the same working-unit settings as the owner.

The first divergence was a generated cylinder pcurve evaluated without the
occurrence settings. In inch output, this selected a different seam and changed
the shared circle's replacement interval from the reference three-quarter turn to a
quarter turn. Both replacements still had the same combined node count, masking
the incorrect sample positions in count-only comparisons.

`sampleReferencePeriodicMissingSeamCircleEdge` now forwards the complete settings to
both the seam selector and the retained owner-pcurve resolver. Projection math,
range copying and tessellation remain unchanged. Reference diagnostics confirm that
both replacement parameter walks match the reference walks exactly after forwarding.

The focused regression checks the rendered planar consumer's positions, normals
and oriented triangle graph in millimeters, inches and feet, at default and custom
deflection settings. The compound-cylinder controls also check the complete model
and deliberately varied periodic rails, including reference unused boundary nodes.
