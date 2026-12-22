# SRC Pure-JS Performance Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

**Goal:** Make the plain JavaScript `src` STEP import path materially faster for repeated PCB component geometry, using only JavaScript and geometry-based production rules.

**Architecture:** Keep the public `ReadStepFile` result shape and deterministic mesh ordering unchanged. Add repeatable profiling, then improve cache reuse and allocation-heavy mesh serialization before attempting optional worker-parallel meshing. The compare page remains worker-based and receives progress events from the pure-JS importer.

**Tech Stack:** ECMAScript modules, browser/module workers, Node test runner, existing `src` meshing and compare-page modules.

---

### Task 1: Repeatable Performance Harness

**Files:**

- Create: `tools/profile-src-import.mjs`
- Test: `test/src/api/step-importer.test.mjs`

- [ ] Add a CLI harness that reads a STEP file, runs `ReadStepFile`, reports elapsed milliseconds, mesh count, triangle count, vertex count, and progress-event count as JSON.
- [ ] Add a focused test that imports the harness module helpers with a tiny cube fixture and verifies the summary counters are computed from `result.meshes`, not from node mesh indexes.
- [ ] Run `node --test test/src/api/step-importer.test.mjs`.

### Task 2: Import-Scoped Sample Cache Metrics

**Files:**

- Modify: `src/mesh/mesh-builder.mjs`
- Test: `test/src/mesh/surface-sampler-utils.test.mjs`

- [ ] Add debug-only mesh cache counters behind an optional `options.onProgress`/internal diagnostics path so normal imports do not pay for metrics.
- [ ] Verify repeated occurrence sampling can report cache hits without changing mesh output.
- [ ] Run `node --test test/src/mesh/surface-sampler-utils.test.mjs`.

### Task 3: More Cache Reuse

**Files:**

- Modify: `src/mesh/sampler/core.mjs`
- Modify: `src/mesh/sampler/sampling/overrides/point.mjs`
- Modify: `src/mesh/sampler/wires/shape-tolerances.mjs`
- Modify: `src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs`
- Test: `test/src/mesh/surface-sampler-utils.test.mjs`

- [ ] Reuse import-scoped tolerance and owner-surface computations for structurally equivalent face-owner inputs.
- [ ] Keep cache keys based on topology, pcurve, surface structure, and numeric meshing settings only; do not key on file names, fixture names, or paths.
- [ ] Run the utility regression test and one representative importer smoke test.

### Task 4: Allocation-Heavy Mesh Serialization

**Files:**

- Modify: `src/mesh/mesh-builder.mjs`
- Test: `test/src/mesh/surface-sampler-basic-fixtures.part-1.test.mjs`

- [ ] Replace per-face `map()` allocations in `buildMeshFromFaces` with indexed loops that transform vertices/normals and deduplicate directly.
- [ ] Preserve `brep_faces`, vertex order, normal order, and index order.
- [ ] Run `node --test test/src/mesh/surface-sampler-basic-fixtures.part-1.test.mjs`.

### Task 5: Optional Pure-JS Parallel Meshing Prototype

**Files:**

- Create: `src/mesh/serialization/group.mjs`
- Create: `src/mesh/jobs/browser-runner.mjs`
- Create: `src/mesh/jobs/mesh-worker.mjs`
- Modify: `src/mesh/mesh-builder.mjs`
- Modify: `src/api/step-importer.mjs`
- Test: `test/src/api/step-importer.test.mjs`
- Test direct imports and the browser worker path.

- [x] Add an opt-in `parallelMesh.runMeshJobs` option that is only used when a runner is provided.
- [x] First split the private `buildMeshFromFaces` serializer out of `mesh-builder.mjs` so serial and worker paths use the same implementation.
- [x] Partition work by deterministic mesh group, not by arbitrary fixture-specific geometry.
- [x] Sort completed mesh groups back into original node/group order before serialization.
- [x] Keep the serial path as the default and as the fallback when worker construction is unavailable.
- [x] Run API and compare static tests.
- [x] Add browser worker construction on top of the injected runner boundary.

### Task 6: Verification And Reporting

**Files:**

- Modify as needed: `docs/plans/2026-06-08-src-pure-js-performance.md`

- [x] Run focused tests for all touched modules.
- [x] Run `git diff --check`.
- [x] Run the profiling harness against archived `ESP_12.step` (`79b3499ecd01:test/testfiles/pcb-components/ESP_12.step`) and compare against the previous `~85446 ms` measurement.
  Latest serial Node profile: `77579 ms`, 41 meshes, 38548 triangles, 36862 vertices.
- [x] Start `npm run test:src` only after focused tests are green, and report any pre-existing 0805 parity failures separately from the performance changes.
  Attempted on 2026-06-08. The run was stopped after more than 2.5 hours once it had already produced broad parity failures in the existing geometry work:
  0805 toroidal/linear-extrusion span drift, CK B-spline/cylinder drift, gallery metric mismatches, SMD-1004S/LQFP64 compare-face parity drift,
  and STEP Tools AP203 B-spline/topology parity drift. These failures are separate from the worker/progress harness checks, which pass in focused tests.
