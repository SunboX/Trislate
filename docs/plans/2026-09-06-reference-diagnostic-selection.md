# Explicit reference diagnostic selection

The diagnostic reference build now selects additional output through the active
meshing, edge, projection-point, or shape-healing request. Ordinary reference
imports do not enable these diagnostics.

The audit removed fixture-named triangle and circle probes, fixed triangle and
edge identifiers, coordinate and UV windows, a fixed mesh-node count, and
surface-pole-count selectors. Obsolete focused circle and pcurve logs were
removed where the selected replay or pcurve record already contains the data.
Curve and surface caches, extrema, projection, STEP conversion, and shape
healing retain their useful logs under the existing explicit trace scopes.

No reference geometric predicate, tolerance, evaluator arithmetic, or transfer
algorithm was changed by this cleanup. In particular, circle inspection still
uses the same squared-distance subtraction and tolerance comparison. Reference
production changes made separately by other work are outside this cleanup.
The checked-in `dist` oracle is unchanged.

`test/src/mesh/reference-diagnostic-selection.test.mjs` checks that circle
inspection has no fixed identity or coordinate selectors, and uses arbitrary
code-owned STEP geometry to prove ordinary imports are quiet before and after
selected diagnostics. Traced topology and subsequent mesh output must equal
ordinary output exactly. An arbitrary rational surface also proves cache logs
follow the selected projection scope and do not leak into the next request.

The regression first failed against the existing diagnostic build: an ordinary
import emitted an unconditional meshing-settings log. Rebuilding from the
corrected sources removes that output while preserving the returned geometry.

The staged CMake build and 20 focused reference diagnostic tests passed, including
the existing 2,500-case planar projection oracle sweep. The verified diagnostic
JS/WASM pair was promoted to `build/wasm/Release`; the staged copy remains at
`build/wasm/Release.guard-cleanup.pending`. The new three-test selection suite
also passed against the promoted build.
