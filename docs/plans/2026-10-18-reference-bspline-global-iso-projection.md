# Reference B-spline boundary projection

## First divergence

Isoparametric curve test projects the two source endpoints onto each surface boundary iso with point-to-curve projection. The source implementation previously searched separate C2 intervals and accepted an early sufficiently close minimum. For an open, nearly closing iso this can choose another branch. Even when it reaches the same branch, splitting the natural endpoint from the extended adaptor interval changes the root bracket and its final representable parameter.

The global curve distance search has a separate B-spline branch. It uses a single adaptor, samples each natural knot span with `degree + 1` steps, and extends the first and last spans to the adaptor bounds. The C2-interval dispatch below that branch applies to other curve types. The source boundary projector now uses the B-spline branch's global search and natural-span grid.

The complete boundary-iso reconstruction also formerly projected its endpoint pair with extension disabled, replacing the earlier correct endpoint flags with slightly different roots. It now retains point-to-curve projection's open-curve extension, as the reference isoparametric test does.

## Diagnostic contract

The diagnostic WASM build exports `TraceBSplineCurveProjection` for an arbitrary polynomial or rational B-spline descriptor, point, precision, and optional evaluation parameters. It returns the selected projection, all extrema, extended adaptor bounds, and raw-curve versus adaptor position and first two derivatives values. Inputs are validated. Ordinary import and distributed WASM artifacts are unchanged.

## Verification

`reference-global-iso-minimum.test.mjs` checks four reference endpoint roots and the generated pcurve endpoints on existing reference geometry, plus an independent synthetic near-closing open iso. `reference-bspline-curve-projection-oracle.test.mjs` exercises polynomial, rational, and invalid diagnostic descriptors. Stored-pcurve authority and degenerate-wire tests cover adjacent behavior.

These are upstream projection corrections. Complete importer parity remains a separate acceptance check; the shared wire intersection cut interval and final node/connectivity assertions remain enforced independently.

## Root interval endpoints

The periodic iso control also exposed a difference in scalar root search endpoint insertion. Reference samples the residual with repeated parameter additions, then uses the exact `X0` or `XN` when the first or last residual is within its function tolerance. The JavaScript root collector used the final sampled parameter, which can fall a few ULPs before `XN`. Recording that value can make the periodic upper-end candidate appear slightly closer than the lower-end candidate. The collector now retains the exact interval bounds, as in reference scalar root search endpoint root insertion calls. A polynomial synthetic control exercises intervals whose repeated sampling does and does not land on the exact endpoint; the periodic reference iso oracle then retains parameter zero exactly.

## Degree-dependent root brackets

Global curve distance search passes `degree + 1` to single-interval search for each candidate B-spline extremum. Inside that interval, the scalar root solver searches `max(20, 2 * (degree + 1))` subdivisions for changes of sign. These endpoints determine the Brent bracket and its final Newton correction. Different brackets can produce the same rounded 3D position while retaining different curve parameters. Those parameters become UV coordinates during boundary projection and can change later mesh connectivity. The reference regression exercises the 20-subdivision floor and higher degrees through 25 on rational and polynomial isos, including projections on both sides of a repeated knot.
