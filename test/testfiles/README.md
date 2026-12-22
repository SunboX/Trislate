# Generated test models

Both galleries are built from geometry definitions in this repository. The models use the
[project license](../../.reuse/dep5), and the npm package excludes the entire `test/` directory.

| Gallery | Generator | Checks |
| --- | --- | --- |
| [48 STEP scenes](step-scenes) | [Analytic surfaces, polygons and assemblies](../../tools/generate-step-scenes.mjs) | [Reproducibility, mesh output and occurrences](../src/tools/step-scenes.test.mjs) |
| [19 VRML scenes](vrml-scenes) | [Primitives, grids and transforms](../helpers/vrml-scenes.mjs) | [Scene contents and shape placement](../src/api/vrml-scenes.test.mjs) |

To rebuild both galleries and the [benchmark manifest](models-manifest.json), run these commands
from the repository root.

```sh
npm run generate:step-scenes
npm run generate:vrml-scenes
npm run generate:model-manifest
```

The [test helpers](../src/helpers) also construct inputs in memory. Tests vary the geometry,
units, topology and representation of defects directly. For example, the
[assembly recovery tests](../src/api/assembly-recovery.test.mjs) remove one shared face and
check both affected instances against a clean control. The [VRML feature tests](../src/api/vrml-features.test.mjs)
vary material reuse, attributes and coordinate indexing independently.

See the [coverage guide](../../docs/plans/2026-12-21-generated-test-coverage.md) for the behaviors
under test, verification commands, limits of the comparisons and historical results.
