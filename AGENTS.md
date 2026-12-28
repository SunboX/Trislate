# AGENTS

AI is welcome here, see [AI_POLICY.md](AI_POLICY.md).

## Project Overview

- The `trislate` package reads STEP, VRML, IGES solids and ASCII BREP assemblies in plain JavaScript and returns indexed geometry and a model hierarchy. The modules in `src/` are the product. Browsers, workers and Node.js load exactly these files.
- See the [source map](docs/source-layout.md) for the pipeline and feature directories.
- Tests are in `test/src/`. The CAD model corpus is in `test/testfiles/`.
- Detailed documentation and design notes are in `docs/`, primarily `docs/plans/`.
- `tools/lib/reference-build.mjs` looks for WebAssembly test builds under `reference-builds/`. Set `CAD_REFERENCE_ROOT` to choose another root. Set `CAD_REFERENCE_MODULE` for a diagnostic loader or `CAD_REFERENCE_DIAGNOSTICS_DIR` for a diagnostic build directory.
- There is no dedicated `spec/` directory today. Keep acceptance criteria and scoped implementation notes in `docs/plans/` until a dedicated `spec/` directory is introduced.

## Never Pre-Compile

- Trislate is plain, modern, module-based JavaScript. **We never pre-compile it.** The files in `src/` are the files that run, in the browser, in workers, in Node.js and in the published package.
- Do not add or run a compiler, bundler, minifier or transpiler for the library, its workers, the examples, the demo pages or the benchmarks. This covers esbuild, Rollup, webpack, Vite, Babel, SWC, Terser, TypeScript and similar tools, as well as WebAssembly inside of the importer.
- Do not create, commit or publish a combined script such as a `dist/` bundle or a shared chunk. Do not rewrite modules at build time, and do not add compile hints or code caches.
- Use the newest JavaScript that all supported versions run natively, such as static and dynamic `import`, module workers, private fields and methods, static blocks, `Object.hasOwn()`, `Array.prototype.toReversed()` and transferable typed arrays. If a feature would need a compiler, do not use it.
- The oldest supported versions are Node.js 20, Chrome 110, Edge 110, Firefox 115 and Safari 16.4, as stated under [Install](docs/importing.md#install). Without a compiler, a module that calls a later function such as `Object.groupBy()` or `Iterator.prototype.map()` fails there. The test runner removes these functions, see [`oldest-runtime.mjs`](test/src/helpers/oldest-runtime.mjs). Never raise the supported versions in a bug fix release.
- Make imports faster in the source: better algorithms, no repeated work, compact data and a small module graph. Load a reader with `import()` when a file needs it.
- Measure and profile the modules in `src/`. Results from a bundled or minified copy do not count.
- The scripts that generate number tables, model scenes and manifests write data. They are not a compile step.

## Build, Run, Test

- Install dependencies: `npm install`
- Run the full consolidated suite: `npm test`
- Run `src` tests: `npm run test:src`
- Run the test files that need no reference builds, as GitHub does before it publishes a release: `node test/run-tests.mjs standalone`
- Limit parallel test files with `CAD_TEST_CONCURRENCY`.
- Rebuild the generated galleries after changing their definitions with `npm run generate:step-scenes` or `npm run generate:vrml-scenes`.
- Regenerate the model corpus manifest after changes to generated files with `npm run generate:model-manifest`
- Prefer repo scripts over ad hoc commands when an equivalent script already exists.
- If you touch `src/`, run `npm run test:src`.
- If you touch the public API, a worker, the module graph or compatibility surfaces, run `npm test` and check the importer in a browser.

## Coding Style And Naming Conventions

- Follow `.prettierrc.json`: 4-space indent, single quotes, no semicolons, no trailing commas, `printWidth` 140.
- Keep `.mjs` source files under 1000 lines when practical. Split modules or classes by responsibility before they become hard to navigate.
- Every module in `src/` costs each browser worker a request and about 0.1 ms, even when it is cached. Add a helper to the module that owns its subject instead of creating a file for it. Do not add modules that only pass on exports. See [the size of a module](docs/source-layout.md#size-of-a-module).
- Use curly braces and multiline bodies for every `if` and `else` branch and every `for`, `for…in`, `for…of`, `while`, and `do…while` loop, including single-statement bodies. Keep `else if` chains and put each branch body on its own lines. Format `switch`, `try`, `catch`, and `finally` blocks across multiple lines as well.
- Document every named function and method, including constructors, private helpers, and local named functions. Use JSDoc for JavaScript and Doxygen-style comments for C++.
- Explain the function's responsibility and contract. In JSDoc, name and type every parameter with `@param` and describe what the caller passes. Document optional values, defaults, and nullability. Use a concrete type or a shared typedef for record shapes when the fields matter to the contract.
- Document returns with `@returns`, including promises, sentinel values, and failure results. Use `void` for procedures and `@yields` for generators. Constructors have no return tag. Document exceptions, input mutation, ownership, and callback behavior when they affect callers.
- Add inline comments next to non-obvious decisions. Explain units, coordinate spaces, traversal order, tolerance derivation, and topology invariants where they govern the implementation. For behavior verified by comparison, identify the relevant STEP construct or describe the geometric algorithm and its preconditions. Keep comments aligned with the code and skip comments that merely repeat an operation.
- Treat typed parameter and return documentation as required for existing code you edit as well as new code. Review every signature against its documentation, including local callbacks assigned to names, methods on returned objects, and defaults. Use the most specific type justified by the implementation and callers. Explain the role of each input and result in the algorithm.
- Keep maintained importer code in plain ECMAScript modules (`.mjs`). Use modern JavaScript and typed JSDoc for APIs, data shapes, and generics. Do not add TypeScript, a compile step or a TypeScript runtime. See [Never Pre-Compile](#never-pre-compile).
- Group cohesive operations behind a class API when a module has several related exports or a group of helpers that implement one operation. Use classes to own related state and lifecycle. Group stateless operations with static methods when the class expresses a clear responsibility. Keep standalone entry points where they provide a simpler API.
- Use purpose-built data types with stable shapes. Prefer `Map` and `Set` for keyed collections and use typed arrays for numeric storage when the required precision, indexing, and compatibility support them. Keep public results and worker messages in their documented formats.
- Use ECMAScript private fields and methods for encapsulated state. Use getters for meaningful read access and setters only when assignment enforces an invariant or performs a defined state transition.
- Apply these standards to public and internal code, including private methods, module-local functions, and named callbacks. Put helpers used exclusively by a class in `#private` methods. Keep constants, caches, and configuration owned by one class in private class fields. Use `static #` for class-wide values and `#` instance fields for per-instance values captured from constructor parameters.
- Keep helpers and constants shared by multiple classes or entry points module-local unless another module needs them. Document function parameters and defaults with typed JSDoc. Keep per-call parameters local to the operation that receives them.
- When moving a declaration, move its JSDoc and explanatory comments with it. Merge overlapping comments into the new declaration's documentation while preserving the technical details and source references.
- Put standalone JSDoc type declarations in the owning feature's `types.mjs`. Reference those types from implementation files. Keep method contracts, generic type parameters, and algorithm notes next to the code they document.
- Name methods in the context of their class. Drop repeated type, subsystem, and operation prefixes where the result remains unambiguous. For example, use `Vector3.dot()` and `MeshPlacement.isIdentity()`. Keep qualifiers that distinguish coordinate spaces, algorithms, or contracts.
- Use `async`/`await` for naturally asynchronous flow and preserve error propagation, cleanup, and cancellation behavior. Keep numeric kernels synchronous and benchmark changes to hot paths before claiming a speedup.
- Use `src/index.mjs` as the public ESM entry point. The package, the workers, the examples and the documentation all import modules from `src/`.
- Group related modules by responsibility or geometry family. Use short lowercase kebab-case file names in `src/` and omit prefixes already supplied by the containing directory. Preserve documented public entry points when moving internal modules.

## Testing Guidelines

- Use repo scripts for verification: `npm test` and `npm run test:src`.
- After each meaningful code change, run the relevant test script. Use `npm run bench:browser` to check browser behavior.
- For every feature, fix, or behavior change, add or update tests in `test/`.
- Keep each `.mjs` test file under 1000 lines when practical. Split large suites by domain before they become unwieldy.
- Keep tests focused on observable importer behavior, output structure, geometry counts, hierarchy, colors, and units.
- Parser, topology, meshing, and serializer fixes must stay universal. Never special-case a fixture file name, test name, or project identifier to make one sample pass.
- Do not encode fixture-specific text phrases, labels, or library strings into production parser or meshing rules. Derive behavior from generic structural signals only.
- `src/` production meshing code must not contain fixture-specific coordinates, UV tables, triangle-index templates, or logic/comments keyed to bundled model identifiers.
- Standalone production template modules are forbidden in `src/mesh/sampler/`. If parity requires new behavior, express it as a generic rule derived from topology, surface structure, trim structure, pcurve behavior, knot structure, or numeric thresholds.

## Fix Quality Rules

- When the reference build produces demonstrably incorrect geometry, `src` must render the geometry specified by the source file. Never add a flag, fallback, alternate code path, or test expectation to reproduce a known reference defect. Compare the actual engine results and report the discrepancy. This applies to the public importer, workers, viewers, caches, timings, and diagnostic tools.
- Fixes must always address the general behavior, not a specific example, fixture, file, project, or test case.
- Do not implement workarounds, cheats, allowlists, hard-coded example handling, or special-case logic to make one sample pass.
- When you encounter existing workaround code, cheating behavior, or example-specific handling, rewrite it into general-purpose behavior immediately when it is in scope for the change.
- Keep fixes universal and structural: derive behavior from the underlying data model, format, protocol, or UI contract instead of matching known sample text, filenames, labels, or project identifiers.
- Topology fingerprints are prohibited. Do not select output behavior by an exact combination of edge counts, curve-type counts or sequences, pole counts, or sampled vertex counts merely because it identifies a known model. For example, "10 edges with 6 lines and 4 circles" or "14 edges with 6 B-splines" must not trigger extra vertices or a different triangulation. A structural condition is valid only when the reference algorithm or a general geometric invariant establishes why it is necessary.
- Do not pad vertex buffers with arbitrary unused duplicates, prescribe target vertex or triangle counts, use fixed triangle-index layouts, or fit thresholds and refinement quotas to observed sample output. Derive node allocation, duplicate retention, connectivity, and refinement from the topology, pcurves, tolerances, and meshing algorithms. Document how the reference algorithm determines each required numeric constant and condition.
- Investigate existing instances of these patterns when encountered during the work and replace them with general-purpose behavior justified by the reference algorithm. Renaming, moving, hiding, or wrapping a workaround in a helper does not fix it. Do not preserve one merely to keep an existing count assertion green.
- Before implementing a parity fix, locate the first divergence from the reference implementation. Compare diagnostic traces with the corresponding geometry algorithms. Extend the diagnostics when the evidence is incomplete. Verify the replacement against reference output, including positions, normals, triangle connectivity, and unused-node retention where relevant, and exercise structurally varied inputs. Matching gallery totals or one model's appearance alone is insufficient to establish parity.
- After fixing code, run the appropriate repo-owned tests and do not modify tests just to make a workaround pass.

## Fixture And Sample Data Rules

- Treat external CAD models in `test/testfiles/` as read-only, including after a file move. Preserve their original bytes. Change generated scenes through their builders. Fix the parser, topology transfer, mesher, or renderer when a model imports or displays incorrectly.
- Use repo-owned fixtures, public reference CAD samples, or deliberately obfuscated synthetic data only.
- Do not add proprietary or source-derived customer, vendor, or project CAD files to the repository.
- All models in `test/testfiles/` are generated locally. Keep focused damage and recovery cases in memory alongside their clean controls.
- For new fixtures, extract only the minimum information needed for the test, obfuscate identifiers, and prefer embedded test data or code-owned fixture helpers where possible.
- Fixture helper APIs, fixture names, and embedded labels should stay generic and non-source-descriptive.
- Do not introduce parser rules or normalizations that depend on a specific fixture name, file path, or recognizable project label.

## Commit And Pull Request Guidelines

- Work directly in the current checkout and current branch. Do not create task-specific Git branches or Git worktrees.
- This rule also applies when the current worktree is dirty. Preserve unrelated user changes and make scoped edits in place instead of creating a branch or worktree for isolation.
- Commit messages should start with a conventional prefix such as `fix:`, `feat:`, `chore:`, `docs:`, or `test:` followed by a short imperative summary.
- When making release-facing library changes intended to ship, update the package version in `package.json`.
- Keep merge or pull request summaries concise and include the verification that was run.
- Attach screenshots for visual browser UI changes, such as the bench pages or gallery output.

## Documentation Guidelines

- Keep the root `README.md` as the primary entry point for the project.
- Keep detailed architecture, behavior, and migration notes in `docs/`.
- Keep scoped plans, acceptance criteria, and rewrite notes in `docs/plans/` until a dedicated `spec/` directory exists.
- Update documentation alongside behavior or architecture changes so it does not drift behind the code.

## Security And Configuration Tips

- Keep secrets out of Git. If environment-specific configuration is added, ensure it is ignored appropriately.
- Validate user-provided input at every browser, worker, and node-facing boundary.
- Prefer local-first defaults and document any outbound network behavior explicitly.
- Do not add telemetry, remote fetches, or external service dependencies without documenting them in `README.md` or `docs/`.
