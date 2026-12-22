# STEP import in JavaScript

This design records the proposal of March 23, 2026. For the current implementation and supported public entry points, see the [source layout](../source-layout.md) and [README](../../README.md).

## Scope

Read STEP files in browsers and Node with JavaScript modules in `src/`. A page should be able to import the reader directly without a build step, binary download or separate process. Keep the public result stable so applications can continue to display assemblies, select meshes and apply colors to individual faces.

The result must preserve the following information.

- `root` describes the assembly hierarchy, including names and mesh references.
- `meshes` holds indexed triangles, positions, optional normals and mesh colors.
- Each `brep_faces` entry identifies a face's inclusive triangle range and any color override.
- Model coordinates reflect the caller's requested linear unit and meshing settings.

The first version targets STEP. IGES, BREP file import, external runtime libraries and packaging the examples fall outside this design.

## Approach

Use ECMAScript modules for parsing, assembly traversal, geometry and tessellation. Keep the numeric operations synchronous. Schedule long tasks at stage boundaries or run them in a module worker, passing ownership of large buffers where possible.

We considered translating individual C++ routines and running an external helper. Translating routines individually would bring their dependencies into the reader. A separate process would prevent direct use on an ordinary web page. The proposed module boundaries let both browser and Node callers share the same parsing and geometry code.

## Architecture

The new implementation should live in `src/` and be split into focused ESM modules.

- `src/api/`
  - Public async APIs.
  - Compatibility methods such as `ReadStepFile` and `ReadFile("step", ...)`.
  - Modern class-based entry points such as `StepImporter` and `StepWorkerClient`.
- `src/runtime/`
  - Worker entry modules.
  - Buffer normalization and transfer helpers.
  - Scheduling utilities using `scheduler.postTask`, `requestIdleCallback`, and fallback chunked yielding.
- `src/step/`
  - STEP Part 21 lexer.
  - Syntax parser.
  - entity table and late reference linker.
  - schema and select-type resolution helpers.
- `src/assembly/`
  - Document graph of independent shape roots and instances of shared definitions.
  - name, color, placement, and assembly traversal logic.
- `src/brep/`
  - Topology and geometry representations used after semantic resolution.
  - transforms, placements, units, and geometric primitives required by supported STEP entities.
- `src/mesh/`
  - Face tessellation.
  - deterministic vertex, normal, and triangle emission.
  - per-face triangle span tracking for `brep_faces`.
- `src/serialize/`
  - Final JSON writer that emits the current public contract.

Browser clients should import `src/` modules directly via `<script type="module">` or module workers.

## Runtime Data Flow

The import pipeline should be staged and asynchronous.

1. Input normalization
   - Accept `Uint8Array`, `ArrayBuffer`, `Blob`, or `File`.
   - Normalize to a single `Uint8Array` representation.
2. Parse stage
   - Tokenize and parse STEP Part 21 content.
   - Build an entity table with lazy references first, then resolve references in a dedicated link pass.
3. Semantic resolution stage
   - Build a JS document model for products, assemblies, placements, colors, names, and units.
   - Place independent shapes under `root` and preserve the order of child occurrences, including repeated uses of a shared part.
4. Geometry construction stage
   - Convert resolved STEP representations into an internal B-Rep graph.
   - Apply transforms and unit conversion before meshing.
5. Meshing stage
   - Tessellate each face deterministically.
   - Preserve face boundaries and face colors for `brep_faces`.
6. Serialization stage
   - Emit `{ success, root, meshes }`.
   - Emit `mesh.name`, optional `mesh.color`, `attributes.position`, optional `attributes.normal`, `index`, and `brep_faces`.

## Public API Design

The compatibility surface should remain familiar while becoming asynchronous internally.

- Compatibility layer:
  - `ReadStepFile(buffer, params)`
  - `ReadFile("step", buffer, params)`
- Modern class layer:
  - `new StepImporter().read(buffer, params)`
  - `new StepWorkerClient().read(buffer, params)`

The compatibility layer should preserve the current result shape. The modern layer may also expose progress events, abort signals, and worker lifecycle helpers, but those additions must not change the result schema consumed by existing examples.

## Scheduling And Concurrency

The library should prioritize responsiveness without changing semantics.

- Main-thread mode:
  - Use async staged execution and periodic yielding for long-running parse and meshing work.
- Worker mode:
  - Prefer a module worker for full import jobs.
  - Use transferable buffers to avoid unnecessary copies.
  - Surface progress updates for examples.
- Scheduling:
  - Prefer `scheduler.postTask` when available in Chromium-based browsers.
  - Fall back to `requestIdleCallback`.
  - Fall back again to timed async chunking when neither is available.

This keeps examples simple while supporting large STEP imports without blocking the UI.

## Compatibility Rules

The rewrite is explicitly compatibility-driven.

- Preserve the current result object shape exactly.
- Preserve deterministic mesh ordering, node ordering, and face span ordering.
- Preserve unit behavior and current parameter names:
  - `linearUnit`
  - `linearDeflectionType`
  - `linearDeflection`
  - `angularDeflection`
- Preserve enough of the current traversal rules to keep hierarchy assertions valid for the existing fixture corpus.
- Fail loudly in development and tests when unsupported entities are encountered instead of silently dropping data.

## Error Handling

Internally, the pipeline should use structured errors.

- `StepSyntaxError`
- `UnsupportedEntityError`
- `SemanticResolutionError`
- `TopologyResolutionError`
- `MeshingError`

The compatibility layer should still convert failures into the familiar `{ success: false }` shape. The modern API may also expose richer error data for direct callers and examples.

## Testing Strategy

Check the importer at each stage with generated scenes under `test/testfiles/step-scenes/` and [independent feature assertions](../performance-tooling.md#independent-feature-tests).

The implementation should add:

- parser-focused unit tests for STEP syntax and entity linking
- semantic tests for names, colors, references, units, and hierarchy
- geometry and meshing tests for deterministic vertex and triangle output
- compatibility tests that compare `src/` results against current expected outputs for representative STEP fixtures
- browser example checks that verify direct source imports from `src/`

The highest priority fixtures are the ones already asserted today:

- simple cube
- CAX-IF samples
- colored assemblies
- unit-sensitive samples
- conical surface sample

## Delivery Strategy

Implement the reader in seven independently testable stages.

1. Source layout, test harness, and browser-direct example wiring.
2. STEP parser and linker with fixture-backed tests.
3. Assembly graph construction and instance placement.
4. core geometry and topology layer.
5. deterministic tessellation and `brep_faces`.
6. API compatibility wrappers and worker runtime.
7. example migration and documentation updates.

Start each stage with a failing test and keep the repository runnable throughout the migration.
