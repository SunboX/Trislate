# Generated importer test coverage

All gallery files come from project geometry definitions. The [source inventory](../../test/testfiles/README.md)
lists the generators for 48 STEP and 19 VRML scenes. Tests that need specific trims, units, assembly
layouts or combinations of defects build their inputs in memory. Running the tests requires neither
the old models nor access to Git history.

The first archived checkout (`79b3499ecd01:test/testfiles`)
preserves 177 STEP files, 20 VRML files and 34 supporting files from the original galleries.
The [recovery archive](evidence/README.md#archived-recovery-inputs) preserves the remaining 2,590 STEP
inputs and controls, their catalogs, the measured results and six external VRML models.

## What to check

| Behavior | Representative tests | Acceptance |
| --- | --- | --- |
| Part 21 and linked entities | [Parser](../../test/src/step/parser.test.mjs), [dimensional metadata](../../test/src/step/dimensional-metadata.test.mjs) | Entity identity, links, schema, product and measurement units |
| Solids, colors and assemblies | [Format coverage](../../test/src/compat/format-coverage.test.mjs), [occurrences](../../test/src/compat/generated-assembly-occurrences.test.mjs), [AP203 solids](../../test/src/compat/generated-ap203-solids.test.mjs) | Nested placements, names, face ranges, colors, unit scaling, mapped and repeated instances |
| Curves and surface transfer | [Surface transfers](../../test/src/compat/generated-surface-transfers.test.mjs), [topology diagnostics](../../test/src/compat/generated-shell-topology-diagnostics.test.mjs) | Parameter domains, orientation, retained poles, adjacent faces and split intervals |
| Planar wires | [Wire transfer](../../test/src/mesh/planar-wire-transfer-reference-parity.test.mjs), [curve intersections](../../test/src/mesh/reference-curve-intersection-polygons.test.mjs), [perforated plate](../../test/src/mesh/planar-holed-delaunay-performance.test.mjs) | Segment removal, tolerances, interference polygons, hole classification and bounded runtime |
| Analytic surfaces | [Sectors](../../test/src/mesh/curved-sector-frontiers.test.mjs), [toroidal intervals](../../test/src/mesh/toroidal-periodic-intervals.test.mjs), [spherical bounds](../../test/src/mesh/reference-spherical-periodic-seam-bounds.test.mjs) | Boundary samples, triangle order, area, complementary domains, pole repair and units |
| Shared edges | [Split vertices](../../test/src/mesh/reference-periodic-vertex-replacement-ranges.test.mjs), [edge tolerances](../../test/src/mesh/reference-toroidal-owner-tolerance.test.mjs), [large shell](../../test/src/mesh/large-shell-tolerance-maps.test.mjs) | Incident line ranges, both owners' projected curves, orientation and tolerance propagation |
| Splines and sweeps | [Spline shells](../../test/src/compat/generated-spline-shells.test.mjs), [sweeps](../../test/src/compat/generated-spline-sweeps.test.mjs), [half-turns](../../test/src/mesh/rational-half-turn-replay.test.mjs), [refinement stages](../../test/src/mesh/trimmed-spline-stage-matrix.test.mjs) | Closed and collapsed ends, holes, pcurves, control nodes, oriented connectivity and shared rails |
| VRML | [Scene generation](../../test/src/api/vrml-scenes.test.mjs), [reader features](../../test/src/api/vrml-features.test.mjs) | Coordinate reuse, material state, nested placements, winding, indices and malformed input |
| Browser and Node gallery | [Generator checks](../../test/src/tools/step-scenes.test.mjs), [gallery comparison](../../test/src/compat/generated-step-gallery-parity.test.mjs) | Reproducible files, nonempty meshes, assembly occurrence counts, attributes and indices |

The [curve owner tests](../../test/src/mesh/curve-owner-trace-matrix.test.mjs),
[surface projection tests](../../test/src/mesh/surface-owner-projection-matrix.test.mjs),
[refinement stages](../../test/src/mesh/trimmed-spline-stage-matrix.test.mjs) and
[toroidal frontier tests](../../test/src/mesh/reference-toroidal-frontier-parity.test.mjs)
exercise the diagnostic reader during a normal test run. The old optional trace suites were tied
to particular face numbers in the retired inputs.

## Malformed input and recovery

- [Record recovery](../../test/src/api/step-recovery.test.mjs) exercises truncated sections, invalid
  tokens, cycles and unresolved references. [Assembly recovery](../../test/src/api/assembly-recovery.test.mjs)
  combines damaged records, UTF-8 product labels and absent faces on repeated parts. It compares
  the remaining geometry against a clean control and checks strict rejection.
- [Finite geometry](../../test/src/compat/empty-import-reference-recovery.test.mjs) checks which
  faces and surface members remain visible after incomplete or inconsistent definitions.
- [Spline validation](../../test/src/compat/bspline-numeric-validation.test.mjs) covers extreme
  coordinates, invalid knots, non-finite normals and the time bound on invalid input.
- [Analytic line trims](../../test/src/compat/analytic-line-trim-reference-parity.test.mjs) and
  [wire repair](../../test/src/compat/reference-wire-topology-repair.test.mjs) check collapsed
  boundaries, missing and contradictory pcurves, open cylindrical wires and closed-curve reversal.
  [Boundary node retention](../../test/src/compat/reference-boundary-node-retention.test.mjs) verifies
  positions and fallback normals even on isolated vertices after structured cloning.
- [VRML feature tests](../../test/src/api/vrml-features.test.mjs) build rows of quads with separate
  color and normal indices. They check material reuse, node order, coordinate indices and placement
  when the file contains fields outside the supported shading model.

These tests cover behaviors used by the importer. They do not replicate every catalog entry or
establish an updated success rate on the archived collection.

## Reproduce the checks

Run these commands from the repository root with the [comparison builds](../source-layout.md#comparison-builds)
available for the full suite. Scene generation uses local geometry definitions.

```sh
npm run generate:step-scenes
npm run generate:vrml-scenes
npm run generate:model-manifest
git diff --exit-code -- test/testfiles
npm test
npm run perf:digest -- compute --out /tmp/candidate.json --jobs 3
npm run perf:digest -- compare tools/perf/reference-digests.json /tmp/candidate.json
```

The [performance guide](../performance-tooling.md) explains the three digest settings and how to inspect a mismatch.
Historical timings, hashes and face identifiers apply to the model set at their recorded revision.
The smaller gallery changes runtime and memory demand. Use the same input set on both sides of any performance comparison.

## Limits of the comparison

The generated cases exercise selected geometric properties. Exact face identities, the full assembly graphs,
and interactions between defects in individual retired files are outside their scope. Large-shell, plate and
rational-surface stress tests have explicit time bounds. They do not measure throughput on the old assemblies.

Exploration outside the passing matrix found cases worth investigating separately.

- A cylindrical slot centered on the zero meridian can change connectivity. Compare
  `buildSlots(true, [0], 0)` in the [slot builder](../../test/src/mesh/generated-slot-and-sector.mjs)
  with a slot at a different phase. With millimeter output, the centered input produced 50 triangles
  in the importer and 110 in the comparison build. The offset case with center −0.48 mm and phase 0.12 radians
  produced 110 in both readers.
- On a capped periodic spline band with spline rails, placing the two seam vertices at 0.10003 and 0.1 radians
  and requesting meters exposed an undefined sample parameter during planar wire construction.
  Certain combinations of a seam-crossing inner wire and a second hole also left an empty face.
  The tests cover short intervals and local edge removal separately. They do not establish automatic repair at this scale.
- Additional [line-trim geometries](../../test/src/helpers/analytic-line-trim-fixture.mjs) exposed
  differences in inch-scaled spherical caps (`chordCap(3.21, 1.07, 4)`) and a transformed torus
  (`reorderedSeam(3.47, 0.89)`). Mesh counts agreed while some coordinates or triangle indices differed.
- For a [spindle torus](../../test/src/helpers/periodic-wire-cases.mjs), rounding both full turns to five
  or six decimal places produced matching meshes. Using the full precision of 2π can collapse the loop
  in the importer while the comparison build keeps two zero-area triangles. Some nearly singular wires
  are checked for spatial extent only. Their vertex ordering can differ.
- Some oblique stored pcurves, eccentric caps and displaced spherical seams produced different vertex order or boundary samples.
  A narrower check on area alone would miss these differences.
- Mixed inch and millimeter product contexts, nested mapped-only assemblies, padded labels and some finite extrusion unit
  conversions produced different results between readers. Extrusion dimensions should be checked against the declared
  vector and parameter interval.
- A non-faceted quadrilateral with one corner 0.002 mm above its support and a declared 0.003 mm uncertainty produced
  different bounding gaps. The faceted case agreed.

These observations concern additional generated inputs. The fixture change leaves the production reader and bundle unchanged.
