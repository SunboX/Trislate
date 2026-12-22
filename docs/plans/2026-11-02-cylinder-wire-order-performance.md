# Cylindrical wire ordering

Period shifts depend on the order of edges in a wire. The importer
may visit its edges in the opposite direction while constructing pcurves, then
restores the original order before replaying the shift. A wire can contain the
same edge object more than once, so ordering uses each edge's first occurrence
and retains the stable order of entries with the same occurrence. An entry whose
edge is no longer present sorts before present edges, as it did with `indexOf`.

The first occurrence is indexed once per wire rather than searched repeatedly
by the sort comparator. This changes neither pcurve construction nor numeric
evaluation. The reference parity checks cover shared spherical and cylindrical
edges, split arcs, orientation changes, output units and full mesh data.

The measured improvement is modest and varies by geometry. Keep browser
comparisons cache-free and compare the same timing boundary against WASM;
matching import speed remains an open performance goal.
