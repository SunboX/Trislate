# Retain generated cylindrical pcurves during mesh preparation

## Reference behavior

Each edge retains its pcurve on the supporting surface for later requests.
The topology transfer context also owns the source geometry for
the duration of an import. SRC can encounter the same read-only curve and
cylinder repeatedly while preparing, checking and sampling a wire.

## Implementation and boundaries

During one synchronous mesh evaluation, retain only pcurves produced by the
cylindrical B-spline interpolation path for source descriptors owned by the same
STEP transfer. Match the working scale, parameter interval, tolerances, and
endpoint continuation seeds with `Object.is`, including signed zero. Stateful
projection options, caller callbacks, diagnostic tracing, missing ownership and
unrecognized generated representations continue through the ordinary projection
path. Retention uses the existing byte-bounded pcurve LRU and removes lookup
records on eviction.

Every consumer receives its own mutable curve and working-curve adaptor objects.
Only coefficients and coordinate arrays privately created by the interpolator
are shared for read-only sampling. Their retained working-UV provenance remains
attached to the arrays; no caller-owned mutable geometry is retained by this
shortcut. The operation-local cache is released when evaluation finishes.

## Acceptance

Compare exact raw positions, normals, triangle indices, unused nodes, metadata
and hierarchy with the reference WASM across varied STEP geometry and mesh settings.
Exercise endpoint seeds, tolerances, signed zero, eviction, debug/stateful
fallbacks, separate operations, and ownership of adaptor objects. Confirm that
write-protecting generated pcurve data does not break the reference comparisons.
Measure completed imports in alternating warm runs with the same worker settings,
cache disabled, and raw-result equality checked independently of timing.
