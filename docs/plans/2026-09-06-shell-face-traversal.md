# Reference shell face traversal

The topology builder used surface and knot signatures to select between entity-ID sorting and a
custom neighbor traversal. These rules produced 146 incorrectly paired face positions across
15 groups in the public Tork comparison, despite all 88 group face sets matching reference.

The replacement follows connected face grouping in the geometry kernel: source faces define the
initial order, each face's stored edges define the neighbor push order, neighbors are marked when
pushed, and a stack performs depth-first traversal. Connected groups are sorted by size while
preserving discovery order for ties. Actual STEP edge entities retain their own identity; sharing
endpoint vertices does not by itself merge two separate edges.

Face orientation correction only replaces the original shell when orientation repair or splitting changes
it. A connected shell with consistent edge orientations therefore retains source face order.
STEP face transfer explicitly reverses EDGE_LOOP wires for reversed faces, so that face
sense cancels during cumulative edge traversal. STEP edge loop transfer also composes each oriented
edge with its underlying edge-curve sense. Polygon loops retain their separate reference convention.
Polygon loop transfer stores the first owner's face orientation in its shared edge binding and
reverses the bound edge for later forward faces. Replaying this state is necessary: treating every
polygon segment as a new forward edge incorrectly triggers shell orientation repair and reorders
otherwise consistent faceted shells.

The new traversal matches all 88 Tork reference groups, including a second import with every STEP
identifier renumbered in descending order. Independent topology checks also match reference for
all faces of 0805, SOT-23, SOP-8, and all seven 4pinplug groups. The four PCB toroidal corner and
AP203 periodic torus fixes are documented separately. No gallery identifiers or geometry tables
are present in the production ordering rule.

Fresh whole-import checks against the checked-in distribution also preserve all ordered face
geometry, boundaries and spans for the 741-face Bernetl, 155-face Clip and 24-face Cylcub examples.
These checks do not assert triangle connectivity equality; their existing diagonal differences
remain separate meshing work.
