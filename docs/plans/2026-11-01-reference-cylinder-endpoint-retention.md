# Retain generated cylinder endpoint pcurves

## Reference behavior

To fit a line in parameter space, project the endpoints of the transferred curve
and check the fit at fixed sample parameters. Store the resulting line or
degree-one B-spline on the edge for reuse on this surface. Repeating that same
projection for a read-only STEP curve and cylinder is redundant when the reference
working interval, tolerance and endpoint continuation are unchanged.

## Lifetime and correctness

Within a synchronous mesh-evaluation scope, the cylinder wire context may retain
only a freshly fitted linear pcurve for a source curve and surface owned
by the same STEP transfer. Its lookup matches the working scale, parameter range,
optional working range, precision and endpoint seeds using `Object.is`. Calls
that require mutable projection results, replay, debug tracing, callbacks, foreign
geometry or an unsupported generated representation use the original operation.

The cache shares only private read-only coefficient and projection-probe arrays,
including their retained working-UV provenance. Each request receives separate
curve, working-curve and endpoint-state objects. Entries share the existing
byte-bounded pcurve LRU; their per-geometry lookup records are removed on
eviction. The cache and generated-object marker are discarded at scope exit.

The cylinder context snapshots diagnostic environment and callback presence only
for its own synchronous execution. A later context checks again, so an import
progress callback that changes tracing between contexts takes effect immediately.
Direct helper calls without a context policy retain the ordinary per-call checks.

## Acceptance

Compare exact reference positions, normals, triangle indices, unused-node retention,
metadata and hierarchy across varied STEP geometry, units and mesh parameters.
Test precision and seed separation, signed zero, cache eviction, unmarked results,
exceptions, stateful/debug fallback and changing tracing between contexts.
Freeze private pcurve arrays and guard hidden provenance writes in a reference model
audit. Measure cache-free imports in alternating warm runs on both small and
larger inputs, verify raw results for every timing pair, and reject a change that
introduces a repeatable regression.
