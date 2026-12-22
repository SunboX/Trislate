# Forward cylinder wire ordering

Wire registration creates the discrete wire by running
wire order check on the forward working face's composed wire. It
stores the returned edge order before mesh boundary repair connects
nearby pcurve endpoints. The sequence is also used when frontier edge polygons
are allocated. Ordering the uncomposed source wire and then reversing an index
list does not reproduce this operation.

The analytic cylinder wire replay now composes the pcurve chains first, runs the
existing reference wire ordering port, and maps its result back to source edge identities.
This is separate from the wire cycle used to classify the face interior. No
endpoint is snapped to a desired coordinate and no triangle diagonal is prescribed.

The original reference healer trace for the public two-cylinder control visits edge
indices `[2, 1, 0, 3]`; the previous JS order was `[3, 2, 1, 0]`. Both orders form
the same cycle, but sequential healing copies a different endpoint across small
gaps. Correct ordering recovers the reference range metrics and complete rendered
graphs for both faces under default and custom deflection settings. The two
regressions fail before this correction and pass afterward. Twenty-two existing
closed-wire, unit, placement, cylinder-metric and periodic controls also pass.

Additional multi-bound planar/shared-circle controls are being checked alongside
the separate physical-edge healing correction. Their status is not inferred from
the bounded cylinder checks above. Complete AP203 gallery parity remains open.
