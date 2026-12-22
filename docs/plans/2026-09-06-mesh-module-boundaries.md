# Mesh construction module boundaries

The mesh-builder and serializer face-rule modules were mechanically split by responsibility. All 121 mesh-builder function bodies and all 32 serializer function bodies retain their original calculations, branches, comments, and declaration order within each extracted module. Previously private functions only gain exports where another module needs them. The extracted mesh-builder dependency graph is acyclic.

The table records the September split. Since November, the face serializer has used the sampler's node indices to retain coincident vertices and unused boundary nodes. [Current reference-parity implementation](2026-11-18-gallery-reference-performance.md#reference-operations)

| Module | Responsibility | Lines |
| --- | --- | --- |
| `mesh-builder.mjs` | Public import orchestration, build context, topology collection, and progress reporting | 387 |
| `mesh-occurrence-settings.mjs` | Root/document meshing scopes and occurrence settings | 428 |
| `mesh-node-jobs.mjs` | Serial/async mesh jobs, names, and representation styles | 557 |
| `mesh-face-sampling.mjs` | Face sampling, orientation, and the single retained sample cache | 284 |
| `mesh-placed-topology-bounds.mjs` | Placed topology bounds and periodic support-derived budgets | 611 |
| `mesh-placed-analytic-bounds.mjs` | Analytic face ranges and projected curve extrema | 496 |
| `mesh-placed-sphere-bounds.mjs` | Spherical trim ranges and placed extrema | 531 |
| `mesh-placement-utils.mjs` | Placement matrices, shared bounds accumulation, and curve support extrema | 561 |
| `mesh-serializer-face-rules.mjs` | Face traversal ordering and existing public exports | 331 |
| `mesh-periodic-face-vertices.mjs` | Periodic face vertex-retention decisions | 716 |

Public imports remain available from `mesh-builder.mjs` and `mesh-serializer-face-rules.mjs`. The performance test that inspects the face-sampling implementation now reads its extracted module, with unchanged assertions. No geometry rule, sampling tolerance, cache key, serializer behavior, or file-limit policy changed.

Verification passed all 36 API, async worker, performance, serializer face-rule, and placed topology-bound tests. Nine selected reference related-representation hierarchy and serializer tests also passed, including out-of-order structured-cloned jobs, reference mesh ownership, face ranges, and graph-derived normals. Public importer loading and `git diff --check` passed.

Together with the earlier projection and periodic-UV extraction, the repository line-count check now reports 43 oversized files instead of 47. Remaining oversized modules require separate ownership and extraction; no threshold or allowlist was introduced.
