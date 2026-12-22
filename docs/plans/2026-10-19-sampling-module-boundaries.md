# Sampling module boundaries

The stored-pcurve and curve-on-surface entry modules retain their existing exports.
Their geometry and projection responsibilities now live in smaller internal modules:

- `stored-pcurve-geometry.mjs` describes and evaluates STEP two-dimensional curves.
- `stored-pcurve-parameters.mjs` resolves oriented domains and same-range endpoint
  projection.
- `curve-on-surface-iso-projection.mjs` resolves exact B-spline surface iso curves.
- `curve-on-surface-evaluation.mjs` constructs owner evaluators and endpoint-line
  pcurves, preserving reference projection precision and working-unit metadata.
- `reference-bspline-surface-wire.mjs` constructs B-spline surface wire pcurves and
  replays their reference ordering, healing and allocation.
- `reference-analytic-curve-tessellation.mjs` holds the reference circular parameter walk
  and analytic ellipse tangential-deflection sampler.

Retained function bodies are unchanged by this extraction. Existing entry paths
re-export moved functions used by the importer. The obsolete `sampleStoredPcurveLoop`
export had no repository callers, tests or public-entry re-exports. Its private
sampling pipeline, including its exact four-edge rail/orientation selector, was
removed. The live stored-pcurve evaluator and tolerance validator are preserved.
Two unused stored-pcurve utilities and an unreferenced baseline diametric cylinder
sweep selector were also deleted rather than carried into the new modules.

The large loop dispatcher still contains live baseline topology selectors. They
remain visible in that module: reducing its line count by moving them would not
replace their behavior with the reference algorithm. Their removal requires separate
first-divergence traces and varied reference regressions. The analytic wire controller
also remains in place while its separate reference torus correction is active.

Validation covers stored-pcurve authority and projection caches, multiwire
B-spline replay, cylinder projection ownership, compound cylinder seams, and
planar ellipse wires. The repository line-count guard continues to report the
remaining oversized modules without exemptions.
