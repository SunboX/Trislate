# Shared cylinder / planar sampling module audit

The entry and its extracted helper have now been deleted. A fresh repository search
confirmed that no production module, test, example or tool imports either file or
references any of its nine exported functions. Reference-derived circular sampling
replaced the former callers. Keeping these orphan modules would retain unsupported
topology selectors and segment additions without an executable purpose. Their
historical findings below explain the deletion; they are not pending live rules.

The shared sampling entry separates generic interval geometry, endpoint-coincidence tolerance, circular row grouping, owner-set queries, sweep arithmetic and parameter-interval sampling into `shared-cylinder-planar-arc-geometry.mjs`. Public entry exports, selector order and selector conditions remain unchanged. There are no module-level caches or WeakMaps in either module; both import the existing authoritative curve/sampling providers, and sampled endpoints retain the original array objects.

The entry is 999 lines and the generic helper is 442 lines. Unsupported explanatory narratives asserting that compiled kernel has specific topology buckets were removed from JSDoc. This extraction does not establish reference justification for the retained selectors below, and does not conceal them in the new helper.

Pending reference investigation, still visible in `shared-cylinder-planar-edge-sampling.mjs`:

- `shouldUseFaceLevelMultiCircleCylinderQuarterArc`: exactly five edges/two lines; angle 1.55–1.59; normalized deflection 0.005–0.02; radius ratio below 0.08.
- `hasSixEdgePlanarCircularClassifierOwner`: exactly six edges comprising three circles and three lines, plus two diametric arcs.
- `hasSimplePlanarSingleArcCapOwner` and `hasSimplePlanarDiametricArcCapOwner`: exactly four edges/one circle/three lines.
- `findShortPlanarSharedCylinderOwner`, `describeDiametricCylinderOwner` and full-rail companion selectors: four-edge/two-circle/two-line combinations.
- `hasLongReversedCylinderConnectorSpan`, `isLongDiametricCylinderOwner`, `describeCompactDiametricCylinderOwner`: connector/radius multipliers 4, 1.5 and 2.
- Cardinal split selection: at least twelve edges/eight lines; angular thresholds 0.75 and 2.5; special four-edge/two-line owner exception.
- `compoundPlanarCapExtraSegment`: topology-selected addition of one segment.

These conditions were preserved for reference-source/trace investigation rather than renamed, moved or treated as validated algorithms. The new helper only executes the intervals and budgets selected by the entry.

Before extraction, the reference missing-seam, periodic replacement and circular fallback controls passed all eight tests. Repeat the same controls after extraction, plus direct before/after output checks when reviewing the split. Repository-wide checks remain with the coordinating task.
