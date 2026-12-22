# Applying repository conventions to maintained code

Approved April 10, 2026. The findings and proposed changes describe the April checkout.
See [AGENTS.md](../../AGENTS.md) for current requirements and the [source layout](../source-layout.md)
for current module boundaries.

## Goal

Document function contracts, split oversized modules by responsibility and share browser rendering code
while preserving the public importer API.

## Scope

Included paths:

- root docs and config files
- `src/`
- browser examples
- `test/`
- `docs/`
- `tools/`

Excluded paths:

- the external geometry kernel and its C++ interface
- `scratch/`
- root `tmp-*.mjs` and other ad hoc probe scripts
- generated or third-party directories such as `node_modules/`, `build/`, and `dist/`

## Constraints

- Preserve existing public entry points, especially `src/index.mjs`.
- Do not rename existing maintained modules just to force a new naming scheme.
- Preserve unrelated user-owned edits already present in the dirty worktree.
- Prefer small, responsibility-based extractions over large cross-cutting rewrites.
- Use the repository scripts for verification.

## April findings

The April review identified three main issues.

1. Several maintained `.mjs` files exceeded the guideline of 1,000 lines where practical.
2. Many functions and methods lacked JSDoc, especially in examples, helpers and meshing internals.
3. The PCB example pages duplicated rendering, metadata, formatting and page status logic.

The largest modules and test suites were in the following areas.

- `src/mesh/sampler/bspline/polygons/index.mjs`
- `src/mesh/sampler/bspline/projected-pcurves/index.mjs`
- `src/mesh/sampler/bspline/complex-patches/index.mjs`
- browser entry points for the model list and paired views
- Historical meshing trace suites (`79b3499ecd01:test/src/mesh`)

## Non-Goals

- Full repo-wide perfection in one pass
- Cosmetic rewrites of stable modules that are already reasonably maintainable
- Behavior changes unrelated to AGENTS compliance
- Changes to the C++ geometry engine or its WebAssembly build

## Design Summary

Apply a prioritized maintained-code compliance pass:

1. Align maintained docs and config with the AGENTS guidance where needed.
2. Add missing JSDoc and brief explanatory comments in maintained touched areas.
3. Split the worst oversized maintained files at existing responsibility seams.
4. Keep current public entry files stable by turning them into thinner orchestration shells where needed.
5. Update tests and docs so structure changes remain discoverable.

## Architecture

### 1. Root Docs And Config Alignment

Review maintained root-level docs and config for mismatches with the current maintained-code structure and AGENTS expectations.

Expected actions:

- keep `README.md` as the main entry point
- keep package scripts aligned with the intended maintained workflows
- document any maintained structure changes that affect contributors

### 2. Shared browser code

The gallery and comparison pages shared enough behavior to justify a common module alongside the page entry points.

Shared responsibilities to extract:

- viewer and shared renderer lifecycle
- camera-state panel rendering and output updates
- import-result summarization and metadata collection
- bounds, color, label, and formatting helpers
- page-level and card-level status rendering

Expected result:

- the model list gets its own entry point
- paired views get their own entry point
- shared helpers live in adjacent example-local modules

### 3. Organizing `src/mesh/sampler/` by responsibility

The most oversized maintained meshing modules already contain clusters of related helpers that can move into adjacent files without changing their callers.

#### `projected-bspline-curve-on-surface.mjs`

Natural extraction seams:

- projection/evaluation entry flow
- interpolation and approximation helpers
- linear-system and basis helpers
- surface derivative evaluators

Expected result:

- keep the current file as the stable import surface
- extract lower-level helpers into adjacent modules under the same directory
- add JSDoc and concise comments around non-obvious projection and derivative behavior

#### `structured-bspline-polygon-patches.mjs`

Natural extraction seams:

- patch and loop entry points
- constrained triangulation utilities
- helpers for restoring triangulation state from an ordered sequence of edge and vertex operations
- trimmed-surface sample assembly helpers

Expected result:

- keep current exported entry points stable
- move deep replay and triangulation helpers into adjacent modules
- document non-obvious frontier, constrained-edge, and replay-state behavior

#### Other Oversized Maintained `src` Modules

Review nearby modules that still exceed the recommended size. Extract an operation only when its inputs, results and state ownership are clear.

### 4. Test Structure Cleanup

The original meshing trace file contained 158 tests. Extracting helpers would still leave unrelated
geometry cases in a single suite. The [generated test coverage guide](2026-12-21-generated-test-coverage.md)
describes the current split by geometry and processing stage.

Expected result:

- split by parity or meshing domain into smaller test files
- move reusable loaders, rounders, and assertions into helper modules
- keep test behavior focused on observable parity outcomes

### 5. JSDoc And Comment Policy For Touched Maintained Code

For every maintained function or method changed in this pass:

- document each parameter, its type and its purpose, including defaults and nullable values
- document return values, failure cases and side effects where applicable
- keep comments brief and only for non-obvious behavior
- explain non-obvious changes to mesh state, topology, STEP records, assembly placement and renderer state

Do not try to add JSDoc to every untouched function in the repository if that would create excessive churn without structural benefit.

## File Strategy

Keep each public entry point and place supporting code in adjacent modules.

Examples:

- page bootstrap files keep imports and startup flow
- shared formatting, summary, and rendering utilities move into adjacent modules
- large meshing modules keep their exported API while delegating to smaller helpers
- test files split by domain while reusing shared fixtures and helper modules

This approach preserves existing imports and reduces the risk of broad behavioral regressions.

## Verification

Minimum verification rules:

- if `src/` changes: run `npm run test:src`
- if examples or compatibility-facing behavior changes: run `npm test`
- if example page structure changes materially: check the affected pages in a browser

Do not claim compliance or success based only on static inspection.

## Risks And Mitigations

### Overlapping edits

Several `src` and `test/src` files had local edits during the review. Keep extractions small enough
to preserve unrelated changes in the current checkout.

### Moving tightly coupled meshing functions

Risk:

- moving helper functions in meshing code can introduce import or behavior regressions

Mitigation:

- keep public exports stable
- extract leaf helpers first
- run the maintained test suite after each meaningful batch

### Example page regressions

Risk:

- shared-module extraction can break DOM wiring or viewer state updates

Mitigation:

- keep page bootstrap logic explicit
- centralize only code already duplicated between the pages
- verify with `npm test` and a local browser sanity pass

## Acceptance Criteria

- Any changed maintained root docs and config remain aligned with the current maintained-code workflow.
- Any maintained function or method changed in this pass has JSDoc before the pass is complete.
- Any maintained module changed in this pass includes concise comments where parity or renderer behavior is not obvious.
- Split the large modules in the [April findings](#april-findings) by responsibility. Document any deferrals needed to preserve unrelated edits or stable imports.
- The main public ESM entry point remains `src/index.mjs`.
- Maintained tests are updated to match any new module boundaries introduced by this pass.
- Verification is run according to the touched areas.
