# Reference cylinder range arithmetic

The Doghouse cylindrical face had identical sampled positions and triangle counts but two different triangles and four different normals. Reference and JS retained the same UV range. The first divergence was surface length estimation along V: reference accumulated 127.00000000000757, JS 127.00000000000773. The resulting U metric differed by three ULPs and changed a nearly cocircular Delaunay decision.

Cylinder point evaluation sums radial X, radial Y, axial and location terms in that order. 3D distance evaluates the square root of the ordered sum of squared coordinate differences. The JS metric evaluator added the location first and called `Math.hypot`. It now reproduces the reference expressions. The diagnostic prototype matches both accumulated V length and U metric exactly and passes the complete strict Doghouse model comparison.

The regression compares the complete public model in default and foot units, plus extracted surface variants with cyclic rotation and translation under an independent absolute budget. The implementation does not identify a model or topology count.
