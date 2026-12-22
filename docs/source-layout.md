# Source layout

When you import from `'trislate'`, Node.js and bundlers load [`dist/src/index.mjs`](../dist/src/index.mjs).
The build takes its public exports from [`src/index.mjs`](../src/index.mjs).
Both expose the STEP, VRML, IGES and BREP readers, the browser cache and the geometry transfer helpers.

For examples and the public API, see [Importing CAD files](importing.md).

## Development

Use a checkout of [SunboX/Trislate](https://github.com/SunboX/Trislate) for development.
The npm package omits the test corpus, test runner and benchmark tools. Run these commands
from the repository root to install the development dependencies and build the
[JavaScript bundle](#bundle). Rebuild after changing `src/`.

```sh
npm ci
npm run build:src
```

For a quick check in a fresh clone, run the packaging, STEP recovery and VRML scene tests.
These checks use only the files in the repository.

```sh
node --test test/src/repo/*.test.mjs test/src/api/step-recovery.test.mjs test/src/api/vrml-scenes.test.mjs
```

Both `npm run test:src` and the full `npm test` suite include comparisons that require
[external reference builds](#comparison-builds). Set `CAD_TEST_CONCURRENCY` to limit the number of test
files running in parallel. To check just the VRML reader and generated scenes, run

```sh
node --test test/src/api/vrml-importer.test.mjs test/src/api/vrml-tokens.test.mjs test/src/api/vrml-scenes.test.mjs test/src/api/vrml-features.test.mjs
```

After changing the [curve-fitting formulas](#fitting-and-linear-algebra), run `npm run generate:fitting-tables`.
For [elementary function approximations](numerical-compatibility.md), run `npm run generate:elementary`.
Rebuild the bundle after either change.

Regenerate the galleries with `npm run generate:step-scenes` and `npm run generate:vrml-scenes`, then
run `npm run generate:model-manifest` to refresh file names and sizes.

See the [performance tools](performance-tooling.md) for profiling and the
[verification archive](plans/evidence/README.md) for historical results.

## JavaScript importer

| I’m looking for | Start here |
| --- | --- |
| Public format dispatch, STEP import stages, or runtime options | [`src/api/`](../src/api/) |
| STEP Part 21 tokens, records, damaged-input recovery, or entity references | [`src/step/`](../src/step/) |
| Products, assembly instances, representation links, presentation styles, or document units | [`src/assembly/`](../src/assembly/) |
| STEP faces, shells, wires, or edge descriptors | [`src/brep/topology/`](../src/brep/topology/) |
| ASCII BREP records, locations and shared solid meshing | [`src/brep/exchange/`](../src/brep/exchange/) |
| IGES fixed-width records, entity pointers, styles and solid geometry | [`src/iges/`](../src/iges/) |
| Curve parameters, pcurves, intersections, transforms, or transfer repairs | [`src/brep/`](../src/brep/) |
| Analytic surface evaluators, B-spline caches, or point projection | [`src/brep/surfaces/`](../src/brep/surfaces/) |
| Model bounds, deflection, occurrence placement, or mesh dispatch | [`src/mesh/`](../src/mesh/) |
| Face sampling or tessellation for a particular support | [`src/mesh/sampler/`](../src/mesh/sampler/) |
| Result hierarchy, mesh transforms, or standalone wire export | [`src/serialize/`](../src/serialize/) |
| VRML tokens, scene syntax or indexed mesh construction | [`src/vrml/`](../src/vrml/) |
| Browser import cache or transferable result buffers | [`src/browser/`](../src/browser/) |
| Generated STEP and VRML examples | [STEP generator](../tools/generate-step-scenes.mjs) and [VRML generator](../test/helpers/vrml-scenes.mjs) |
| In-memory geometry and error recovery cases | [Independent feature tests](performance-tooling.md#independent-feature-tests) |

The [STEP reader](../src/api/step-importer.mjs) drives tokenization and reference linking,
then builds a document of products, instances, placements and styles. B-rep transfer derives topological faces and wires.
The [mesh builder](../src/mesh/mesh-builder.mjs) groups occurrences, resolves their
meshing settings, and uses the [face sampler](../src/mesh/sampler/core.mjs). The
[result writer](../src/serialize/result-writer.mjs) applies occurrence placement and emits
the public hierarchy and indexed geometry.

Within the sampler, `bspline/`, `cone/`, `cylinder/`, `extrusion/`, `planar/`, `sphere/`,
and `torus/` hold support-specific algorithms. Shared edge sampling, pcurves, periodic
domains, wires, and triangulation live in sibling directories. Parallel dispatch and its
worker are in [`mesh/jobs/`](../src/mesh/jobs/). The bundle keeps its worker alongside
the public bundle so the browser can resolve the worker URL relative to the entry.

The [VRML tokenizer](../src/vrml/tokens.mjs) reads the bytes of a file once and stores its tokens in typed
arrays. The [parser](../src/vrml/parser.mjs) refers to node bodies and number lists by token indices, so a
reused definition is read again from the same tokens.

Related geometry operations have class APIs, including [`Vector3`](../src/brep/placement/vector3-utils.mjs)
for XYZ arithmetic, [`BsplineCurve`](../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs)
for curve evaluation, [`StepUnits`](../src/assembly/semantic-builder/units.mjs) for unit transfer, and
[`DelaunayTriangles`](../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs) for triangle legalization.
Use the class name for context and keep method names focused on the operation, as in `Vector3.dot()` and
`BsplineCurve.evaluatePoint()`. Read the class declaration for its public operations and the private implementation
in the same file. Import standalone operations from the module that implements them.

Stateful classes own the lifecycle of a [VRML scene scope](../src/vrml/mesh-builder.mjs),
[polygon cleanup](../src/mesh/sampler/bspline/polygons/replay-polygon-interior-cleanup.mjs),
or [worker dispatch](../src/mesh/jobs/browser-runner.mjs). Their JSDoc record definitions live in
the feature's `types.mjs`, such as [STEP exchange types](../src/step/types.mjs) and
[replay mesh types](../src/mesh/sampler/bspline/polygons/types.mjs). Worker messages and public
geometry results use plain records with the existing array shapes.

## Exchange readers

[`ReadFile`](../src/api/read-file.mjs) routes `igs` and `iges` to the [IGES reader](../src/iges/reader.mjs)
and `brep` to the [ASCII BREP reader](../src/brep/exchange/reader.mjs). Both build
[linked topology](../src/brep/exchange/mesh.mjs) directly in memory. The shared mesher and result
writer handle deflection, face ranges, surface normals and placed vertex arrays.

The [IGES parser](../src/iges/parser.mjs) pairs directory entries with their parameter records.
Length-prefixed strings can span records and contain delimiters. Each manifold solid links
shells, faces, loops, edge lists and vertex lists by directory pointers. The reader keeps
vertex identity separate from coordinate equality and checks that every shell edge has two uses.
The [IGES tests](../test/src/api/iges-importer.test.mjs) check colors, transformed blocks,
slanted sides, tetrahedra, signed volumes, units and malformed inputs.

The [BREP parser](../src/brep/exchange/parser.mjs) reads numbered geometry tables and resolves
reverse-numbered shape references. It composes signed powers of [locations](../src/brep/exchange/locations.mjs)
in file order. A definition contributes local geometry once, while every occurrence contributes
to the bounds used for relative deflection. Serialized curve limits pass through to the sampler
so rounded angular endpoints survive even when two vertices coincide. The
[BREP tests](../test/src/api/brep-importer.test.mjs) compare full arrays for repeated cylinders,
check transformed boxes and exercise invalid shape references and open boundaries.

## Numerical methods

### Elementary functions

The analytic surface and curve evaluators use binary64 inputs and outputs. A change to the last
bit of a projected angle can move an edge across a trimming tolerance. Tests therefore compare
complete geometry as well as individual function values. The [numerical compatibility guide](numerical-compatibility.md)
records the retained Arm and Sun coefficients, generated tables and accuracy checks.

- The [logarithm](../src/brep/surfaces/analytic/numeric/logarithm.mjs) uses a separate approximation
  close to one. Elsewhere it reduces the input around one of 128 centers selected by the
  [logarithm generator](../tools/math/logarithm.mjs). Splitting the center keeps the
  low bits when subtracting two nearly equal values.
- [Real powers](../src/brep/surfaces/analytic/numeric/power.mjs) use a [second grid](../tools/math/power.mjs)
  whose reciprocals have eight significant bits. Multiplying the leading 26 bits of the exponent
  and logarithm gives an exact product. The residual is added after exponential range reduction.
- The [exponential](../src/brep/surfaces/analytic/numeric/binary-exponential.mjs) reduces its
  argument to the nearest multiple of ln(2)/128. The [generator](../tools/math/exponential.mjs)
  takes seven square roots of two to obtain the spacing of the scale factors. The
  [hyperbolic functions](../src/brep/surfaces/analytic/numeric/exponential.mjs) use a separate
  approximation of the exponential increment to avoid cancellation near zero.
- [Circular functions](../src/brep/surfaces/analytic/numeric/trigonometry.mjs) share the same
  reduction by quarter turns. For very large arguments the [reducer](../src/brep/surfaces/analytic/numeric/large-angle-reduction.mjs)
  computes π and its reciprocal in fixed point on first use. The [split angles](../tools/math/trigonometry.mjs)
  and [arctangent rotations](../tools/math/arctangent.mjs) are computed offline.
- The [circular coefficients](../src/brep/surfaces/analytic/numeric/circular-coefficients.mjs)
  for sine, cosine, tangent, arcsine and arctangent retain their original rounding and permission notices.
  Arccosine shares the arcsine approximation. Alternative fits changed some projected angles
  by one representable step and produced different mesh coordinates and triangle indices.

Run `npm run generate:elementary` to regenerate the range reduction, scaling and rotation tables, then `npm run build:src`. The [accuracy checks](../test/src/mesh/elementary-accuracy.test.mjs)
use high-precision values and independent series. The [geometry digests](performance-tooling.md)
check complete STEP imports under three parameter sets. Matching the tested cases does not establish
bitwise identity for all binary64 inputs.

### Fitting and linear algebra

The [dense solver](../src/brep/numeric/svd.mjs) computes a minimum-norm least-squares solution.
It uses Householder reflections to reduce the matrix to bidiagonal form, then applies shifted QR
steps and Givens rotations. Back substitution omits zero singular values and values below the
relative cutoff. The default cutoff is one millionth of the largest singular value.

The importer reads two tables generated by `npm run generate:fitting-tables`. The generator works
offline from the mathematical definitions. Its [fixed-point arithmetic](../tools/math/precision.mjs)
retains 90 decimal places for the polynomial recurrences, root calculations and matrix operations.

- [Bernstein fits](../tools/math/bernstein.mjs) use a Gauss–Legendre rule with `2n + 1` nodes
  for degrees 5 through 10. The integral of the product of basis polynomials `i` and `j` is
  `C(n,i) C(n,j) / ((2n + 1) C(2n,i+j))`, where `C` denotes a binomial coefficient.
  Fixing position and tangent at both ends leaves the interior columns of the mass matrix.
  Their Gram matrix determines the free control points. The sampled basis uses 15 significant
  digits for the signed nodes and basis values. For powers above two, the generator splits
  each exact power into a power of two and a remainder. Rounding the remainder to binary64
  before adding it back keeps the last digit stable across JavaScript engines. Geometry
  sampling uses the full binary64 nodes.
  Projected conics use the same degree-eight table as general curve fits.
- [C1 interpolation](../tools/math/jacobi.mjs) adds normalized Jacobi modes to a cubic Hermite
  interpolant. Multiplying each mode by `(1 − x²)²` preserves both endpoint positions and tangents.
  The generator evaluates the modes at the positive nodes of a 30-point Gauss–Legendre rule.
  It also computes their stationary points to bound the error from dropping higher modes.

The [table tests](../test/src/tools/fitting-tables.test.mjs) regenerate both modules in memory
and check the basis identities and integrals.

## Comparison builds

The JavaScript importer runs without WebAssembly. Some tests, benchmarks and the
[gallery audit](reference-parity-audit.md) use WebAssembly builds for comparison.
[Build discovery](../tools/lib/reference-build.mjs) starts in `reference-builds/` at the
repository root. Set `CAD_REFERENCE_ROOT` to use a different directory with the same layout.

| Directory relative to the reference root | Purpose |
| --- | --- |
| `dist/` | Released reader for comparing public import results and timing |
| `build/wasm/Release/` | Instrumented reader for tracing intermediate meshing decisions |

Each directory should contain one JavaScript loader and a matching WebAssembly binary
with the same base name, such as `importer.js` and `importer.wasm`.
For diagnostics, `CAD_REFERENCE_DIAGNOSTICS_DIR` overrides the instrumented build directory.
`CAD_REFERENCE_MODULE` selects its loader directly and takes precedence over directory discovery.
Neither diagnostic setting changes the released reader.

## Bundle

[`tools/build-src.mjs`](../tools/build-src.mjs) writes `dist/src/` with esbuild. `chunk.mjs` holds the importer,
`index.mjs` the public exports and `mesh-worker.mjs` the message handler of the mesh worker. All three files
belong together.

Every page and worker compiles the importer again, and most models are finished before the JavaScript engine has
optimized the functions they need. The [cold-start plugin](../tools/bundle/cold-start-plugin.mjs) therefore rewrites the
modules on their way into the bundle. The files in `src/` keep their classes and loops, and running them directly gives
the same results.

| Module in `tools/bundle/` | Transformation |
| --- | --- |
| [`static-method-hoisting.mjs`](../tools/bundle/static-method-hoisting.mjs) | Turns static class methods into module functions, so a call no longer looks up the class and the method. A class keeps its methods when the module text cannot rule out a visible difference. |
| [`indexed-iteration.mjs`](../tools/bundle/indexed-iteration.mjs) | Reads arrays by index in `for…of` loops and array patterns. [`iteration-runtime.mjs`](../tools/bundle/iteration-runtime.mjs) covers all other iterables. |
| [`eager-arrow-functions.mjs`](../tools/bundle/eager-arrow-functions.mjs) | Puts callbacks in parentheses, so that the engine compiles them together with the surrounding function. |
| [`builtin-bindings.mjs`](../tools/bundle/builtin-bindings.mjs) | Binds functions such as `Math.abs` to module variables. |
| [`module-tokens.mjs`](../tools/bundle/module-tokens.mjs) | Splits the module text that esbuild prints into tokens for the transformations above. |

The transformations rely on a few properties of `src/`, which the [bundle tests](../test/src/tools/bundle-cold-start.test.mjs)
check. Class names are unique across all modules and no name contains a dollar sign, which marks generated names.
Generators have no `finally` block and iterators have no `return` method, because an indexed loop that ends early
does not close its iterator.

## Measurement tools

| Responsibility | Directory |
| --- | --- |
| Exact-output digests, Node allocation and timing, CPU profile analysis, work copies | [`tools/perf/`](../tools/perf/) |
| Chrome bench, profile and cold-start pages, bench bundles, headless runner | [`tools/browser-bench/`](../tools/browser-bench/) |

[Performance tooling](performance-tooling.md) explains how to use them without changing importer output.
