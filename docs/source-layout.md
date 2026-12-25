# Source layout

Trislate is written in plain JavaScript modules and never compiled or bundled. When you import from `'trislate'`,
you load [`src/index.mjs`](../src/index.mjs) and the modules it refers to, in Node.js and in the browser alike.
The entry module exposes the STEP, VRML, IGES and BREP readers, the browser cache and the geometry transfer helpers.

For examples and the public API, see [Importing CAD files](importing.md).

## Development

Use a checkout of [SunboX/Trislate](https://github.com/SunboX/Trislate) for development.
The npm package omits the test corpus, test runner and benchmark tools. There is nothing to install or
build. A change in `src/` takes effect on the next import. The [module test](../test/src/repo/plain-modules.test.mjs)
checks that browsers can resolve every import and that no compiler enters the package.

The modules run as they are, so they may only use what the [supported versions](importing.md#install) provide.
`node test/run-tests.mjs` therefore takes away the functions that came later, such as `Map.groupBy()`, before a test
file starts. [`oldest-runtime.mjs`](../test/src/helpers/oldest-runtime.mjs) lists them. A newer syntax does not show up this way.
Before a release, also run `node test/run-tests.mjs standalone` with Node.js 20 itself.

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

Regenerate the galleries with `npm run generate:step-scenes` and `npm run generate:vrml-scenes`, then
run `npm run generate:model-manifest` to refresh file names and sizes.

See the [performance tools](performance-tooling.md) for profiling and the
[verification archive](plans/evidence/README.md) for historical results.

## Size of a module

A browser requests, checks and links every module separately, once per worker. In Chrome this takes about 0.1 ms
per module even when the file is cached. A module therefore holds a complete subject and not a single helper.

- Put a new helper into the module that owns the operation, or into a neighbor with the same subject.
- Start another module when the existing one would exceed 1,000 lines, or when it serves a different subject.
- Import a value from the module that defines it. A module that only passes on the exports of others costs a request and adds nothing.
- Keep generated tables and modules with their own license notice in separate files.
- Keep the paths that applications load by address: `src/index.mjs`, `src/api/`, `src/browser/` and `src/mesh/jobs/mesh-worker.mjs`.

[Module loading in 1.2.0](plans/2026-12-23-module-loading-1.2.0.md) has the measurements behind these rules.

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
| Browser import cache, import worker or transferable result buffers | [`src/browser/`](../src/browser/) |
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
worker are in [`mesh/jobs/`](../src/mesh/jobs/). The browser resolves the worker URL relative to
the module that starts it.

The [general face mesher](../src/mesh/sampler/general/face-mesher.mjs) covers curved faces that no specialized
sampler knows. It unrolls the wires into the [parameter plane](../src/mesh/sampler/general/surface-chart.mjs),
finds the [regions between them](../src/mesh/sampler/general/trimmed-regions.mjs) and divides the triangles
of each region until they follow the surface. A closed surface needs a cut to become flat. Where the holes leave no straight line
free, the [cut leads from hole to hole](../src/mesh/sampler/general/hole-route.mjs). The plane is distorted around a pole, such as the tip of a
cone, where a whole line of it is a single point. The mesher therefore looks for folded triangles at the end and replaces their longest sides.
The [boundary check](../src/mesh/sampler/general/boundary-check.mjs) compares the open sides of a finished mesh with the
wires of its face. When a specialized sampler missed a part of the face, the general mesher replaces its mesh.
Its triangles differ from those of the [comparison builds](#comparison-builds), so it never takes over a face that is already covered.
The [wire combinations](../test/src/compat/generated-wire-combinations.test.mjs) test bands, patches, caps and holes on every support.

A profile that meets its axis forms a tip, such as the top of a cone or a ball. All angles around the axis are the same point there, and the
surface beside it faces every direction. A line does not end at its tip, and a circle goes on behind it, so the importer
[looks for the tips](../src/brep/surfaces/analytic/adaptors/revolution-parameters.mjs) itself. An edge that ends in a tip
[keeps the angle](../src/mesh/sampler/bspline/projected-pcurves/revolution-interpolation.mjs) that it has beside it. The
[refinement](../src/mesh/sampler/bspline/refinement/candidate-collection.mjs) compares no normals in a tip and takes no angle from it, so that a cone
becomes a fan of triangles from its tip to its rim. A circle that turns around its own diameter passes every place twice, once with each side of
the surface. The [wires of the face](../src/brep/topology/wires/wire-vertices.mjs) show which half it means, and the mesher only gets this one. A
face without a border covers the whole surface and looks outwards. The [note on tips](plans/2026-12-25-tips-of-turned-faces-1.3.3.md) lists the
rules and the results.

Two faces that meet at an edge need the same points on it, or a gap opens between them. The cut of a closed surface divides the edges that
it crosses, and only one of the two faces may know this cut. The sampler therefore collects the
[cuts of all faces on an edge](../src/mesh/sampler/periodic/seam-cuts.mjs) and gives each face the points of the same parts. It visits the faces
in the order of the file. The first one that divides an edge creates the vertex, and all others keep it together with its parameter, although their
own curves can meet the edge a rounding error beside it. An arc first gets the points that its own curve needs. After that, the
[surfaces beside it](../src/mesh/sampler/pcurves/owner-pcurves.mjs) add theirs, in the same order for each of the faces.

The ring at the end of a tube starts and ends at the same point, but on a closed surface its parameters lie one whole turn apart. The
[repair of gaps](../src/mesh/sampler/pcurves/wire-healing.mjs) leaves such a turn alone, because the next step joins its ends with a seam. The
[note on tubes](plans/2026-12-25-tubes-without-a-seam-1.3.3.md) shows what happened to thin tubes without this rule.

A STEP file can write the same surface in several ways. A line that turns around an axis or moves along a path forms a plane, a cone or a
cylinder, and [the importer describes it as such](../src/brep/surfaces/analytic/core.mjs). The descriptor keeps the original surface, because the
limits of a [trim](../src/brep/surfaces/analytic/descriptors/trims-and-offsets.mjs) and of a face without edges are parameters of the line.
A face without edges covers the whole rectangle of its limits, and the general face mesher fills it.
Some outlines walk an edge into a face and back again. The [wire of the face](../src/brep/topology/wires/wire-vertices.mjs) drops
such an edge where nothing lies behind it, and keeps it as a [slit](../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs) where it leads to a hole.
Other outlines touch themselves at a vertex. No triangle reaches across it, so the
[triangulation](../src/mesh/sampler/general/polygon-triangulation.mjs) divides the areas on both sides one by one.

Two steps look at the curves of a face before they calculate anything expensive. The
[mesh face checker](../src/mesh/sampler/triangulation/mesh-face-checker.mjs) finds crossings between the edge polygons of planar
faces. When the lines and circles of a face keep enough distance from each other, it can rule them out without building the polygons. The
[bounds of a shape](../src/mesh/bounds/working.mjs) leave out curved faces that lie inside the box of the other faces.
[First imports in 1.2.2](plans/2026-12-23-first-imports-1.2.2.md) shows what these steps save.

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

Stateful classes own the lifecycle of a [VRML scene scope](../src/vrml/parser.mjs),
[polygon cleanup](../src/mesh/sampler/bspline/polygons/polygon-predicates.mjs),
or [worker dispatch](../src/mesh/jobs/browser-runner.mjs). Their JSDoc record definitions live in
the feature's `types.mjs`, such as [STEP exchange types](../src/step/types.mjs) and
[replay mesh types](../src/mesh/sampler/bspline/polygons/types.mjs). Worker messages and public
geometry results use plain records with the existing array shapes.

## Exchange readers

[`ReadFile`](../src/api/read-file.mjs) routes `igs` and `iges` to the [IGES reader](../src/iges/reader.mjs)
and `brep` to the [ASCII BREP reader](../src/brep/exchange/reader.mjs). Both readers build linked topology
directly in memory. The shared mesher and result writer handle deflection, face ranges, surface normals
and placed vertex arrays.

`ReadFile` comes with the readers of all formats. [`loadReader`](../src/api/load-reader.mjs) knows the same format names,
but it requests the modules of a reader only when it is asked for that format. The [import worker](../src/browser/import-worker.mjs) uses it.

The IGES reader pairs directory entries with their parameter records.
Length-prefixed strings can span records and contain delimiters. Each manifold solid links
shells, faces, loops, edge lists and vertex lists by directory pointers. The reader keeps
vertex identity separate from coordinate equality and checks that every shell edge has two uses.
The [IGES tests](../test/src/api/iges-importer.test.mjs) check colors, transformed blocks,
slanted sides, tetrahedra, signed volumes, units and malformed inputs.

The [BREP parser](../src/brep/exchange/parser.mjs) reads numbered geometry tables and resolves
reverse-numbered shape references. It composes signed powers of locations in file order.
A definition contributes local geometry once, while every occurrence contributes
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
- The [exponential](../src/brep/surfaces/analytic/numeric/elementary-functions.mjs) reduces its
  argument to the nearest multiple of ln(2)/128. The [generator](../tools/math/exponential.mjs)
  takes seven square roots of two to obtain the spacing of the scale factors. The hyperbolic
  functions in the same module use a separate approximation of the exponential increment to avoid
  cancellation near zero.
- [Circular functions](../src/brep/surfaces/analytic/numeric/elementary-functions.mjs) share the same
  reduction by quarter turns. For very large arguments a reducer
  computes π and its reciprocal in fixed point on first use. The [split angles](../tools/math/trigonometry.mjs)
  and [arctangent rotations](../tools/math/arctangent.mjs) are computed offline.
- The [circular coefficients](../src/brep/surfaces/analytic/numeric/circular-coefficients.mjs)
  for sine, cosine, tangent, arcsine and arctangent retain their original rounding and permission notices.
  Arccosine shares the arcsine approximation. Alternative fits changed some projected angles
  by one representable step and produced different mesh coordinates and triangle indices.

Run `npm run generate:elementary` to regenerate the range reduction, scaling and rotation tables. The [accuracy checks](../test/src/mesh/elementary-accuracy.test.mjs)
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

## Measurement tools

| Responsibility | Directory |
| --- | --- |
| Exact-output digests, Node allocation and timing, CPU profile analysis, work copies | [`tools/perf/`](../tools/perf/) |
| Chrome bench, profile and cold-start pages, source copies, headless runner | [`tools/browser-bench/`](../tools/browser-bench/) |

[Performance tooling](performance-tooling.md) explains how to use them without changing importer output.
