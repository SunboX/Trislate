# Reference projection heap ties

## First divergence

A planar multiwire face retained all 58 reference boundary nodes and the exact reference range deltas. Comparing the Watson insertion snapshots found identical point coordinates, insertion order, and oriented graphs through the first 54 inserted nodes. The next two points had equal floating-point `U + V` projections but entered in opposite orders. Four final triangles then differed despite identical public positions and normals.

Constrained Delaunay triangulation uses a max heap to sort both the initial nodes and later batches by the sum of their coordinates. Sifting down chooses the larger child, then stops only when that child is strictly smaller than the parent. Equal child and parent keys still move down the heap. The JavaScript helper previously required a strictly larger child before moving it.

## Change and verification

The shared projection heap now follows the reference equal-key movement. No numeric tolerance, tie-breaking index, topology condition, or mesh quota is introduced.

Three synthetic equal-key sequences were independently evaluated with the standard C++ heap construction and sorting algorithms, then used as unit references. They fail before the change. The planar public-face regression also fails before the change on its four triangle differences. The corrected heap reproduces all 58 reference insertion positions in the diagnostic trace.

Integration verification includes the complete joint reference mesh audit for 0603, C2.5A, A14AB4P and SOIC-8 before and after the change, along with varied retained planar, cylinder and B-spline frontiers. Full repository and gallery checks remain coordinated by the integration task.
