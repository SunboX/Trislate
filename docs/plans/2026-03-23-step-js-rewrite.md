# JavaScript STEP importer implementation plan

This March 23, 2026 plan records the proposed tasks, tests and initial code sketches. The sketches show intermediate states, including deliberately incomplete implementations. Test paths use the consolidated `test/src/` layout. The [source map](../source-layout.md) lists the current modules. The examples below use generated STEP scenes. The original plan (`79b3499ecd01:docs/plans/2026-03-23-step-js-rewrite.md`) records the earlier fixture names and expectations.

## Goal

Read STEP in plain JavaScript with no build step for source modules. Preserve the `root`, `meshes` and `brep_faces` contract used by the browser and Node examples.

## Design

Tokenize STEP Part 21 records, parse their arguments and link entity references. Build the assembly graph before applying placements and converting units. Use the resulting boundary representation to tessellate faces in a deterministic order, then serialize the hierarchy and mesh buffers. Add a worker entry point for long-running imports.

Use ECMAScript modules, Node's built-in test runner, a local HTTP server and browser module workers. The scheduling proposal uses `scheduler.postTask`, `requestIdleCallback` and transferable buffers. Start each stage with a failing test against the expected result for a fixture or a short STEP record.

### Task 1: Create The `src` Baseline And Compatibility Entry Point

**Files:**
- Create: `src/index.mjs`
- Create: `src/api/step-importer.mjs`
- Create: `src/runtime/scheduler.mjs`
- Create: `test/src/helpers/fixture-loader.mjs`
- Create: `test/src/api/step-importer.test.mjs`
- Modify: `package.json`
- Check the asynchronous entry points and the success and failure result shapes.

**Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';

test('exports StepImporter and ReadStepFile from src', async () => {
  const mod = await import('../../../src/index.mjs');
  assert.equal(typeof mod.StepImporter, 'function');
  assert.equal(typeof mod.ReadStepFile, 'function');
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/api/step-importer.test.mjs`
Expected: FAIL with module-not-found for `src/index.mjs`.

**Step 3: Write minimal implementation**

```js
export class StepImporter {
  async read(buffer, params = null) {
    return ReadStepFile(buffer, params);
  }
}

export async function ReadStepFile(buffer, params = null) {
  void buffer;
  void params;
  return { success: false };
}
```

Add `package.json` script:

```json
{
  "scripts": {
    "test:src": "node --test test/src/**/*.test.mjs"
  }
}
```

**Step 4: Run test to verify it passes**

Run: `node --test test/src/api/step-importer.test.mjs`
Expected: PASS.

**Step 5: Commit**

```bash
git add package.json src/index.mjs src/api/step-importer.mjs src/runtime/scheduler.mjs test/src/helpers/fixture-loader.mjs test/src/api/step-importer.test.mjs
git commit -m "feat: scaffold src step importer entrypoint"
```

### Task 2: Implement The STEP Tokenizer

**Files:**
- Create: `src/step/tokenizer.mjs`
- Create: `test/src/step/tokenizer.test.mjs`
- Reference: `test/testfiles/step-scenes/box.step`

**Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenizeStep } from '../../../src/step/tokenizer.mjs';

test('tokenizes entity refs, identifiers, strings, punctuation, and numbers', () => {
  const tokens = tokenizeStep("DATA;#12=PRODUCT('Cube','',(#1),#2);ENDSEC;");
  assert.deepEqual(
    tokens.slice(0, 10).map((token) => token.type),
    ['keyword', 'punctuation', 'entity_ref', 'punctuation', 'identifier', 'punctuation', 'string', 'punctuation', 'string', 'punctuation']
  );
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/step/tokenizer.test.mjs`
Expected: FAIL because `tokenizeStep` does not exist.

**Step 3: Write minimal implementation**

```js
export function tokenizeStep(source) {
  const tokens = [];
  // Scan ASCII STEP Part 21 content and emit token objects with type/value/start/end.
  return tokens;
}
```

Cover:
- comments `/* ... */`
- strings with escaped apostrophes
- entity refs like `#123`
- enums like `.T.`
- punctuation and aggregates
- signed integers and decimals

**Step 4: Run test to verify it passes**

Run: `node --test test/src/step/tokenizer.test.mjs`
Expected: PASS.

**Step 5: Commit**

```bash
git add src/step/tokenizer.mjs test/src/step/tokenizer.test.mjs
git commit -m "feat: add step tokenizer"
```

### Task 3: Implement The STEP Parser And Entity Linker

**Files:**
- Create: `src/step/parser.mjs`
- Create: `src/step/linker.mjs`
- Create: `test/src/step/parser.test.mjs`
- Create: `test/src/step/linker.test.mjs`
- Reference: `test/testfiles/step-scenes/box.step`

**Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStep } from '../../../src/step/parser.mjs';
import { loadFixtureBytes, decodeFixtureText } from '../helpers/fixture-loader.mjs';

test('parses header and data entities from the generated box', async () => {
  const bytes = await loadFixtureBytes('test/testfiles/step-scenes/box.step');
  const doc = parseStep(decodeFixtureText(bytes));
  assert.equal(doc.header.fileDescription.name, 'FILE_DESCRIPTION');
  assert.ok(doc.entities.has(1));
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/step/parser.test.mjs test/src/step/linker.test.mjs`
Expected: FAIL because parser and linker modules do not exist.

**Step 3: Write minimal implementation**

```js
export function parseStep(source) {
  return {
    header: new Map(),
    entities: new Map(),
    sections: []
  };
}

export function linkStepEntities(document) {
  return document;
}
```

Implement:
- HEADER and DATA section parsing
- typed records with raw arguments
- aggregate parsing for `()`
- omitted values as explicit sentinel values
- second-pass resolution of `#` references into linked entities

**Step 4: Run test to verify it passes**

Run: `node --test test/src/step/parser.test.mjs test/src/step/linker.test.mjs`
Expected: PASS.

**Step 5: Commit**

```bash
git add src/step/parser.mjs src/step/linker.mjs test/src/step/parser.test.mjs test/src/step/linker.test.mjs
git commit -m "feat: parse and link step entities"
```

### Task 4: Build The Semantic Document Graph For Names, Assemblies, Colors, And Units

**Files:**
- Create: `src/assembly/document-model.mjs`
- Create: `src/assembly/semantic-builder.mjs`
- Create: `test/src/assembly/semantic-builder.test.mjs`
- Check root selection, part instancing, placement and presentation styles.
- Reference: `test/testfiles/step-scenes/box.step`
- Reference: `test/testfiles/step-scenes/gear-array.step`
- Reference: `test/testfiles/step-scenes/blue-block.step`
- Reference: `test/testfiles/step-scenes/inch-bar.step`

**Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs';
import { parseStep } from '../../../src/step/parser.mjs';
import { StepEntityLinker } from '../../../src/step/linker.mjs';
import { loadFixtureText } from '../helpers/fixture-loader.mjs';

test('builds named assembly roots and preserves declared units', async () => {
  const text = await loadFixtureText('test/testfiles/step-scenes/gear-array.step');
  const linked = StepEntityLinker.link(parseStep(text));
  const doc = SemanticDocumentBuilder.build(linked);
  assert.equal(doc.roots[0].name, 'assembly');
  assert.equal(doc.units.length.name, 'millimeter');
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/assembly/semantic-builder.test.mjs`
Expected: FAIL because semantic builder does not exist.

**Step 3: Write minimal implementation**

```js
export function buildSemanticDocument(stepDocument) {
  return {
    units: { length: { name: 'millimeter', scale: 1 } },
    roots: [],
    products: new Map(),
    styles: new Map()
  };
}
```

Implement:
- product and assembly graph resolution
- representation and placement traversal
- name extraction
- style and color inheritance
- unit mapping for the current public params
- independent shape roots and references to definitions shared across assembly occurrences

**Step 4: Run test to verify it passes**

Run: `node --test test/src/assembly/semantic-builder.test.mjs`
Expected: PASS.

**Step 5: Commit**

```bash
git add src/assembly/document-model.mjs src/assembly/semantic-builder.mjs test/src/assembly/semantic-builder.test.mjs
git commit -m "feat: build semantic step document graph"
```

### Task 5: Serialize Hierarchy And Mesh Metadata Parity For Simple Fixtures

**Files:**
- Create: `src/serialize/result-writer.mjs`
- Create: `src/api/read-file.mjs`
- Create: `test/src/compat/fixture-parity.test.mjs`
- Modify: `src/api/step-importer.mjs`
- Modify: `src/index.mjs`
- Reference: `test/test.js`

**Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadStepFile } from '../../../src/index.mjs';
import { loadFixtureBytes } from '../helpers/fixture-loader.mjs';

test('matches the generated box root structure', async () => {
  const bytes = await loadFixtureBytes('test/testfiles/step-scenes/box.step');
  const result = await ReadStepFile(bytes, null);
  assert.deepEqual(result.root, {
    name: '',
    meshes: [],
    children: [{ name: 'Box', meshes: [0], children: [] }]
  });
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/compat/fixture-parity.test.mjs`
Expected: FAIL because `ReadStepFile` still returns `{ success: false }`.

**Step 3: Write minimal implementation**

```js
export function writeImportResult(document, meshes) {
  return {
    success: true,
    root: document.rootNode,
    meshes
  };
}
```

Implement:
- `ReadFile('step', ...)`
- root-node serialization
- stable mesh indexing
- mesh name and mesh color emission
- exact property names matching the current library

Check the result hierarchy with `step-scenes/box.step`, `step-scenes/gear-array.step` and `step-scenes/hexagonal-prism.step`.

**Step 4: Run test to verify it passes**

Run: `node --test test/src/compat/fixture-parity.test.mjs`
Expected: PASS for the metadata-only assertions added in this task.

**Step 5: Commit**

```bash
git add src/serialize/result-writer.mjs src/api/read-file.mjs src/api/step-importer.mjs src/index.mjs test/src/compat/fixture-parity.test.mjs
git commit -m "feat: serialize compatible step import metadata"
```

### Task 6: Implement Planar Topology Meshing And `brep_faces`

**Files:**
- Create: `src/brep/topology/index.mjs`
- Create: `src/brep/placement/transforms.mjs`
- Create: `src/mesh/sampler/planar-mesher.mjs`
- Create: `src/mesh/mesh-builder.mjs`
- Create: `test/src/mesh/planar-mesher.test.mjs`
- Modify: `src/api/step-importer.mjs`
- Modify: `test/src/compat/fixture-parity.test.mjs`
- Check triangle winding, index offsets and the inclusive triangle span for each face.

**Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadStepFile } from '../../../src/index.mjs';
import { loadFixtureBytes } from '../helpers/fixture-loader.mjs';

test('emits six faces and twelve triangles for the generated box', async () => {
  const bytes = await loadFixtureBytes('test/testfiles/step-scenes/box.step');
  const result = await ReadStepFile(bytes, null);
  assert.equal(result.meshes.length, 1);
  assert.equal(result.meshes[0].index.array.length, 36);
  assert.equal(result.meshes[0].brep_faces.length, 6);
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/mesh/planar-mesher.test.mjs test/src/compat/fixture-parity.test.mjs`
Expected: FAIL because no geometry is emitted yet.

**Step 3: Write minimal implementation**

```js
export function buildMeshFromFaces(faces) {
  return {
    attributes: {
      position: { array: [] }
    },
    index: { array: [] },
    brep_faces: []
  };
}
```

Implement:
- transform propagation before vertex emission
- deterministic triangle order
- face-first mesh assembly
- optional normals when available
- `brep_faces.first` and `brep_faces.last`
- mesh-level and face-level colors

**Step 4: Run test to verify it passes**

Run: `node --test test/src/mesh/planar-mesher.test.mjs test/src/compat/fixture-parity.test.mjs`
Expected: PASS for box geometry assertions.

**Step 5: Commit**

```bash
git add src/brep/topology/index.mjs src/brep/placement/transforms.mjs src/mesh/sampler/planar-mesher.mjs src/mesh/mesh-builder.mjs src/api/step-importer.mjs test/src/mesh/planar-mesher.test.mjs test/src/compat/fixture-parity.test.mjs
git commit -m "feat: add planar topology meshing"
```

### Task 7: Implement Curved Surface Meshing And Deflection Controls

**Files:**
- Create: `src/brep/surfaces/analytic/index.mjs`
- Create: `src/brep/surfaces/bspline/index.mjs`
- Create: `src/mesh/sampler/index.mjs`
- Create: `test/src/mesh/curved-sector-frontiers.test.mjs`
- Modify: `src/api/step-importer.mjs`
- Modify: `test/src/compat/fixture-parity.test.mjs`
- Reference: `test/testfiles/step-scenes/cone.step`
- Reference: `test/testfiles/step-scenes/stepped-sleeve.step`

**Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadStepFile } from '../../../src/index.mjs';
import { loadFixtureBytes } from '../helpers/fixture-loader.mjs';

test('keeps the conical trim between its two boundary circles', async () => {
  const bytes = await loadFixtureBytes('test/testfiles/step-scenes/cone.step');
  const result = await ReadStepFile(bytes, null);
  assert.equal(result.meshes.length, 1);
  const mesh = result.meshes[0];
  assert.ok(mesh.index.array.length > 0);
  assert.equal(mesh.index.array.length % 3, 0);
  const heights = mesh.attributes.position.array.filter((_, i) => i % 3 === 2);
  assert.ok(Math.abs(Math.min(...heights) - 4.1) < 1e-6);
  assert.ok(Math.abs(Math.max(...heights) - 11.1) < 1e-6);
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/mesh/curved-sector-frontiers.test.mjs test/src/compat/fixture-parity.test.mjs`
Expected: FAIL because curved-surface support is incomplete.

**Step 3: Write minimal implementation**

```js
export function sampleSurface(surface, params) {
  void params;
  return {
    positions: [],
    normals: [],
    triangles: []
  };
}
```

Implement:
- plane, cylinder, cone, sphere, torus support
- trimmed face boundary sampling
- B-spline and NURBS surface evaluation needed by fixture set
- `linearDeflectionType`, `linearDeflection`, and `angularDeflection`
- stable triangulation so repeated runs produce identical arrays

**Step 4: Run test to verify it passes**

Run: `node --test test/src/mesh/curved-sector-frontiers.test.mjs test/src/compat/fixture-parity.test.mjs`
Expected: PASS for conical and cylindrical surface assertions.

**Step 5: Commit**

```bash
git add src/brep/surfaces/analytic/index.mjs src/brep/surfaces/bspline/index.mjs src/mesh/sampler/index.mjs src/api/step-importer.mjs test/src/mesh/curved-sector-frontiers.test.mjs test/src/compat/fixture-parity.test.mjs
git commit -m "feat: mesh curved step surfaces"
```

### Task 8: Drive Full Fixture Parity Across The Existing STEP Corpus

**Files:**
- Modify: `test/src/compat/fixture-parity.test.mjs`
- Modify: `src/assembly/semantic-builder.mjs`
- Modify: `src/brep/topology/index.mjs`
- Modify: `src/mesh/mesh-builder.mjs`
- Modify: `src/serialize/result-writer.mjs`
- Reference: `test/test.js`
- Reference: `test/testfiles/step-scenes/gear-array.step`
- Reference: `test/testfiles/step-scenes/blue-block.step`

**Step 1: Write the failing test**

```js
test('keeps repeated gear placements and the block color', async () => {
  const gears = await ReadStepFile(await loadFixtureBytes('test/testfiles/step-scenes/gear-array.step'), null);
  const block = await ReadStepFile(await loadFixtureBytes('test/testfiles/step-scenes/blue-block.step'), null);
  assert.equal(gears.root.children[0].children.length, 5);
  const [red, green, blue] = block.meshes[0].color;
  assert.ok(blue > green && green > red);
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/compat/fixture-parity.test.mjs`
Expected: FAIL on one or more of hierarchy, color, or triangle-count assertions.

**Step 3: Write minimal implementation**

Exercise placement, color, units, planar faces and curved trims with generated inputs. Check the following public fields against the expected geometry and metadata.
- `result.root`
- `mesh count`
- selected `index.array.length` values
- mesh colors
- `brep_faces`

**Step 4: Run test to verify it passes**

Run: `node --test test/src/compat/fixture-parity.test.mjs`
Expected: PASS for the full STEP parity suite.

**Step 5: Commit**

```bash
git add src/assembly/semantic-builder.mjs src/brep/topology/index.mjs src/mesh/mesh-builder.mjs src/serialize/result-writer.mjs test/src/compat/fixture-parity.test.mjs
git commit -m "feat: reach step fixture parity"
```

### Task 9: Add Worker Runtime And Update All Examples To Use `src` Directly

**Files:**
- Create: `src/runtime/worker-protocol.mjs`
- Create: `src/runtime/browser-worker-entry.mjs`
- Create: `src/api/step-worker-client.mjs`
- Create: `test/src/runtime/worker-protocol.test.mjs`
- Modify: `src/index.mjs`
**Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerRequest, parseWorkerResponse } from '../../../src/runtime/worker-protocol.mjs';

test('worker protocol preserves format, params, and transferable buffer metadata', () => {
  const request = createWorkerRequest('step', new Uint8Array([1, 2, 3]), null);
  assert.equal(request.format, 'step');
  assert.equal(request.buffer.byteLength, 3);
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/runtime/worker-protocol.test.mjs`
Expected: FAIL because the worker protocol module does not exist.

**Step 3: Write minimal implementation**

```js
export function createWorkerRequest(format, buffer, params) {
  return { format, buffer, params };
}
```

Use `src/index.mjs` for direct imports and the module worker entry for asynchronous browser reads. Both paths should return the same geometry and hierarchy.

**Step 4: Run test to verify it passes**

Run: `node --test test/src/runtime/worker-protocol.test.mjs`
Expected: PASS.

Manual browser verification:
- all examples load modules from `src`
- the source examples request no separate runtime loader or binary
- worker example finishes with a successful import

**Step 5: Commit**

```bash
git add src/runtime/worker-protocol.mjs src/runtime/browser-worker-entry.mjs src/api/step-worker-client.mjs src/index.mjs test/src/runtime/worker-protocol.test.mjs
git commit -m "feat: add worker runtime and migrate examples"
```

### Task 10: Update Documentation And Wire Final Verification

**Files:**
- Modify: `README.md`
- Modify: `package.json`
- Modify: `test/test.js`
- Modify: `test/src/compat/fixture-parity.test.mjs`

**Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

test('readme documents src direct-import usage', async () => {
  const readme = await fs.readFile(new URL('../../../README.md', import.meta.url), 'utf8');
  assert.match(readme, /src/);
  assert.doesNotMatch(readme, /You will need two files from the `dist` folder/);
});
```

**Step 2: Run test to verify it fails**

Run: `node --test test/src/compat/fixture-parity.test.mjs`
The initial check should fail while the README still requires a separate runtime download.

**Step 3: Write minimal implementation**

Update:
- `README.md` to describe the new direct-source browser workflow
- `package.json` scripts so `npm test` includes the new parity suite
- Route the existing STEP checks through the public module in `src/`.

The original proposal used the following test scripts.

```json
{
  "scripts": {
    "test:src": "node --test test/src/**/*.test.mjs",
    "test": "node --test test/src/**/*.test.mjs"
  }
}
```

**Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

Manual verification:
- re-open all examples
- confirm direct imports from `src`
- confirm no dist dependency remains in examples or README

**Step 5: Commit**

```bash
git add README.md package.json test/test.js test/src/compat/fixture-parity.test.mjs
git commit -m "docs: document src step importer workflow"
```
