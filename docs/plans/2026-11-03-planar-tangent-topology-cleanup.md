# Planar tangent topology and edge budgets

Wire repair splits intersecting planar wires into physical edges and
propagates shared edge replacements to the other owning faces before meshing. A
segment-count increment does not retain the intersection vertex, the child-edge
parameter intervals, or their shared identities.

The JavaScript transfer now relies on `healPlanarShellIntersections` for that
operation and no longer adds a guessed segment count for circular holes tangent
to a planar outline. Subsequent edge sampling consumes the actual healed pieces.
The shared plane/cylinder edge-budget calculation remains in place.

Reference topology diagnostics on generated tangent wires show the split outline,
split circle, and shared companion edge. Regression coverage compares complete
reference and JavaScript imports for tangent, intersecting, and separated circles,
including a second face sharing a circular edge and an alternate output unit.
