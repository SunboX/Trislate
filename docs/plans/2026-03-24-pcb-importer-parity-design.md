# PCB Importer Parity Design

**Date:** 2026-03-24

**Goal:** Make the plain JavaScript `src` STEP importer match valid WebAssembly results for the bundled PCB component fixtures, including rendered geometry and exported mesh metadata.

## Current State

The original browser check rendered both importers side by side, and the bundled PCB fixtures provide a stable regression corpus. A parity sweep against the comparison importer currently shows mismatches on 30 of 33 fixtures, with the main gaps falling into mesh partitioning, mesh and face color scope, missing or reordered face output, and triangle and vertex totals.

The comparison build traverses the assembly and exports a triangle mesh for each solid and each shell outside a solid. Any standalone faces share an additional mesh. Face order determines the triangle ranges in `brep_faces`. The shape label supplies the mesh color, while an explicit face style overrides that color for its triangle range.

## Chosen Approach

Compare both readers on the same input and investigate each difference in the importer. If a reference mesh conflicts with the source geometry, preserve the geometry and document the discrepancy.

The work should proceed in this order:

1. Match mesh partitioning and mesh numbering with the reference solid, shell, and standalone-face traversal model.
2. Match mesh color and face color scope and precedence with the reference assembly behavior.
3. Match face extraction and ordering closely enough that `brep_faces` spans and per-face comparisons stay stable.
4. Match tessellation behavior on the remaining curved and trimmed faces until triangle and vertex counts converge.

This order is intentional. Mesh partitioning and color scope affect large visible differences and also change the baseline for later count comparisons. Tessellation work should come last so it can target the true residual geometry gaps instead of compensating for upstream structure mistakes.

## Implementation Shape

- `src/brep/topology/index.mjs` should expose topology grouped by ordered mesh buckets rather than one flat face list for an entire semantic node.
- `src/mesh/mesh-builder.mjs` should build and return multiple meshes per semantic node when the grouped topology requires it.
- `src/assembly/semantic-builder/` and the face color indexing in `src/brep/topology/index.mjs` should be tightened so representation-level mesh color and face-level overrides match the baseline assembly lookup rules.
- `src/mesh/sampler/index.mjs` should be adjusted only after the structural parity issues are fixed, using targeted fixture regressions that compare `src` output against the comparison importer.

## Testing Strategy

Every behavior change starts with a failing regression test in `test/src/compat/pcb-components-regressions.test.mjs` or a small helper-driven parity test that compares specific bundled fixtures against the comparison importer.

The regression loop should verify:

- mesh count parity for multi-body fixtures
- triangle and vertex count parity for representative curved fixtures
- colored face and color count parity for style-heavy fixtures
- stable `brep_faces` spans or representative face-normal alignment where direct face ordering matters

The browser compare page remains a secondary verification tool. Verify the exported data first, then compare the left and right renders in Chrome.
