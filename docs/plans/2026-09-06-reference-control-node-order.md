# Reference control-node insertion order

Delaunay vertex insertion heap-sorts every accepted control-node batch by the sum of its scaled coordinates. This applies after the initial constrained frontier has been built, including rational surfaces with a collapsed boundary side.

The JavaScript rational surface replay previously forced source order for this control stage when constructing a three-edge collapsed boundary. Reference traces showed that the first control iteration retained the same triangulation, but the second iteration chose a different diagonal. The third iteration then inserted a midpoint on the wrong diagonal. Equal triangle and vertex counts therefore concealed a surface geometry difference.

Removing the control insertion override uses the existing reference heap-order replay. It leaves the initial wire ordering separate from control-node insertion, as in reference. The regression compares four rational patches against checked-in WASM, including every retained position within `1e-9` and the gallery's face geometry/boundary/span summary. A complete 209-face import passes those summaries after the change; this does not claim exact triangle-index or normal arrays.
