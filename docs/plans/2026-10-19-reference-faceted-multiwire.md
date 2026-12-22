# Reference faceted multiwire meshing

## First divergence

The faceted planar faces in the assembly comparison retained the exact same 20 boundary positions and normals, but ten triangle connections differed. The reference original meshing pass recorded a 4-line outer pcurve wire and a 16-line inner wire, with planar range `[0, 200] × [0, 300]`, unit range deltas, and a Watson frontier triangulation. JavaScript bypassed its reference multiwire replay because `POLY_LOOP` edges have transferred line provenance rather than ordinary analytic curve entities, then selected ear clipping because there was no circular edge.

Polygon loop transfer constructs linear pcurves. Shape traversal, mesh boundary repair, mesh initialization and the default planar range splitter process these through the same mesh lifecycle as other planar wires. The existing single-wire polyloop sampler already reproduces the working-unit frame projection, retained line parameter length and endpoint healing. It now also exposes the unhealed line endpoints used for signed wire area; the multiwire replay accepts this provenance before trying ordinary analytic pcurves. Outer-wire selection, hole orientation, node allocation and constrained Watson processing remain shared.

## Validation

The whole assembly comparison now passes the strict audit, including all repeated occurrences. New code-owned faceted faces with 7-, 11- and 16-sided holes, shifted phase, a skewed outer polygon and conversion-based document units match reference retained nodes, normals and oriented triangle graphs in millimeter, inch and foot output. All three tests failed before the change and pass after it. Twenty-four nearby faceted, analytic, intersecting, periodic and shared-circle wire controls pass. No counts, model names, polygon-size signatures or coordinate templates select production behavior.
