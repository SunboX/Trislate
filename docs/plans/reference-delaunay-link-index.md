# Delaunay link identity and lookup

Two endpoint IDs identify a mesh link regardless of traversal direction. The sign of the returned ID tells the caller whether traversal follows the stored direction. Removing a link detaches it from both ordered lists of incident edges and queues its ID for reuse. Its [indexed slot](../../src/mesh/sampler/bspline/polygons/indexed-link-map.mjs) remains readable until another link takes that ID.

## Looking up an endpoint pair

A privately owned triangulation can search the incident links of its endpoints directly. When those lists can change independently, [the link index](../../src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs) maintains a separate table of live pairs. It sorts each pair into `low` and `high` and stores integer endpoints between zero and 2²⁶ with signed 32-bit link IDs in typed arrays. Linear probing resolves collisions, and deletion shifts entries back into the available slots.

A separate map preserves values that cannot be represented in the typed table, including negative zero. For endpoints in the same range its key is `high × (high + 1) / 2 + low`. Each value of `high` occupies a disjoint interval, and every intermediate integer is exactly representable in binary64. Other endpoints use a canonical string key.

## Returning a graph

Before exposing the graph, the importer populates the writable string-keyed map in link allocation order. Later lookups validate the live slot and consult the independently editable diagnostic maps on a miss. A cylinder, cone or torus sampler that needs only the exported triangles can release the index. Diagnostics and subsequent node insertions retain the complete graph.

[Link index tests](../../test/src/mesh/replay-state-link-index.test.mjs) exercise these transitions separately from the [polygon decomposition checks](reference-simple-polygon-precision.md).
