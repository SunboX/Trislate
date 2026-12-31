# Importing CAD files

Use `ReadFile` when your app accepts several formats. Give it the file extension and the contents of the file.
The result contains plain JavaScript arrays that you can pass to your renderer or process in Node.js.

[Node.js quick start](../README.md#quick-start) · [Browser via jsDelivr](#open-a-local-file-in-the-browser) · [Three.js](#rendering-with-threejs) · [Formats](#supported-formats) · [Readers](#readers) · [Results](#use-the-result) · [Tessellation](#units-and-tessellation) · [Options](#optional-geometry)

## Install

Run `npm install trislate` to install the [npm package](https://www.npmjs.com/package/trislate).
To pin [release 1.3.3](https://github.com/SunboX/Trislate/releases/tag/v1.3.3), run
`npm install --save-exact trislate@1.3.3`. The package name resolves to the source modules.
Trislate has no build step. Import the named readers directly.

```js
import { ReadFile } from 'trislate'
```

The importer needs no WebAssembly binaries or network services. The same bytes and reader options
work in Node.js and the browser. Trislate runs in Node.js 20, Chrome 110, Edge 110, Firefox 115, Safari 16.4
and all later versions.

To try the examples without your own CAD file, download [gear.step](../test/testfiles/step-scenes/gear.step)
or [hexagonal-prism.wrl](../test/testfiles/vrml-scenes/hexagonal-prism.wrl) from the source repository.
The [generated scenes](../test/testfiles/README.md) are separate from the npm package.

## Open a local file in the browser

### Import directly from jsDelivr

Save the following page as `index.html`, open it in your browser and choose a STEP, IGES, BREP or VRML file.
The browser loads the ES modules from jsDelivr. The URL pins version `1.3.3` so new releases
do not change the example. The selected file stays on your device.

```html
<!doctype html>
<meta charset="utf-8">
<title>Open a CAD file with Trislate</title>
<label>Open a model <input type="file" accept=".step,.stp,.iges,.igs,.brep,.wrl,.vrml" disabled></label>
<output>Loading Trislate…</output>

<script type="module">
    import { ReadFile } from 'https://cdn.jsdelivr.net/npm/trislate@1.3.3/src/index.mjs'

    const input = document.querySelector('input')
    const output = document.querySelector('output')
    input.disabled = false
    output.textContent = ''

    input.addEventListener('change', async () => {
        const [file] = input.files
        if (!file) {
            return
        }

        input.disabled = true
        output.textContent = 'Reading model…'
        try {
            // For part.step, the extension selects the STEP reader. arrayBuffer() reads the file locally.
            const format = file.name.split('.').pop()
            const model = await ReadFile(format, await file.arrayBuffer(), { fileName: file.name })
            if (!model.success) {
                output.textContent = model.error ?? 'Could not read this model'
                return
            }

            const count = model.meshes.length
            // Add up the triangle counts across all meshes. Each triangle uses three indices.
            const triangles = model.meshes.reduce((sum, mesh) => sum + mesh.index.array.length / 3, 0)
            output.textContent = `${count} ${count === 1 ? 'mesh' : 'meshes'}, ${triangles} ${triangles === 1 ? 'triangle' : 'triangles'}`
        } catch (error) {
            output.textContent = error.message ?? 'Could not open this file'
        } finally {
            input.disabled = false
        }
    })
</script>
```

Selecting [gear.step](../test/testfiles/step-scenes/gear.step) displays `1 mesh, 280 triangles`.
For repeated visits, you can [cache the result in IndexedDB](browser-import-cache.md#reusable-apis).

### Host the modules yourself

To run without a CDN or use the default [STEP workers](#progress-and-workers), serve the modules
from the same origin as the page. Copy the directory `node_modules/trislate/src/` (or [`src/`](../src/)
in a checkout) to `trislate/` next to `index.html`. Serve the directory containing the page over HTTP or HTTPS.
Replace the jsDelivr import with this line.

```js
import { ReadFile } from './trislate/index.mjs'
```

### Load the modules quickly

The importer for solids consists of about 290 modules, so loading time depends on the number of requests.

- **Let the browser cache the modules.** It then also keeps their compiled code. In Chrome the first import of
  [box.step](../test/testfiles/step-scenes/box.step) in a new worker took 7 ms with cached modules and 27 ms without.
  Send `Cache-Control: no-cache` with an `ETag` when files can change under the same URL. Use
  `Cache-Control: max-age=31536000, immutable` when the URL contains the version, as jsDelivr does. Avoid `no-store`.
- **Serve them over HTTP/2 or HTTP/3.** Browsers limit HTTP/1.1 to six parallel requests per host.
- **Keep one worker.** Each new worker loads the modules again. Start it when the page opens and send all files to it.
  The package contains a [worker for this](#read-files-in-a-worker).
- **Load only the reader that you need.** `index.mjs` contains all formats. [`loadReader`](../src/api/load-reader.mjs)
  provides the reader of a single one, so that a VRML file takes four modules instead of the whole importer.

```js
import { loadReader } from './trislate/api/load-reader.mjs'

const read = await loadReader('wrl') // null for an unsupported format
const model = await read(bytes, { fileName: 'part.wrl' })
```

- **Call `import()` once.** When you load the modules with a dynamic `import()`, keep the function that you get. Chrome follows
  all imports of a module again on every call, which takes about 3 ms for the solid readers. `loadReader` keeps its readers.

### Read files in a worker

An import blocks the thread it runs in, so a page should read larger models in a worker.
[`import-worker.mjs`](../src/browser/import-worker.mjs) is a complete module worker. With the modules
hosted as described above, start it once and send it every file.

```js
const pending = new Map()
let worker = startWorker()
let lastId = 0

function startWorker() {
    const started = new Worker('./trislate/browser/import-worker.mjs', { type: 'module' })
    started.addEventListener('message', ({ data: { id, result } }) => {
        pending.get(id).resolve(result)
        pending.delete(id)
    })
    // The browser could not load all modules, for example because the connection was lost.
    started.addEventListener('error', ({ message }) => {
        started.terminate()
        worker = null
        for (const { reject } of pending.values()) {
            reject(new Error(message || 'The import worker could not be loaded.'))
        }
        pending.clear()
    })
    return started
}

async function importFile(file) {
    const format = file.name.split('.').pop()
    const buffer = await file.arrayBuffer()
    const id = ++lastId
    const answer = Promise.withResolvers()
    pending.set(id, answer)
    worker ??= startWorker()
    // The second argument moves the bytes to the worker instead of copying them.
    worker.postMessage({ id, format, buffer, params: { linearDeflection: 0.0015 } }, [buffer])
    return answer.promise
}
```

| Request field | Meaning |
| --- | --- |
| `format`, `buffer`, `params` | The first three arguments of [`ReadFile`](#readers). |
| `options` | The fourth argument. Callbacks cannot be sent to a worker. Use `reportProgress` instead of `onProgress`. |
| `id` | Optional number or string that comes back with the answer. |
| `reportProgress` | `true` sends the [progress](#follow-the-progress) of a STEP file while the worker reads it. |

The worker starts with a handful of modules. When it receives no file right away, it loads the STEP reader in advance,
which also contains nearly everything for IGES and BREP. A VRML file that is sent first needs only its own small reader.

The worker reads one file after the other and answers in the same order with `{ id, result }`. The result has the
[usual fields](#use-the-result), but positions and normals are `Float64Array` and indices `Uint32Array`, which move to
the page without a copy. Pass `new Float32Array(mesh.attributes.position.array)` to your renderer.
A failed import returns `result.success === false`, with a message in `result.error` when there is one,
and the worker continues with the next file.

With `reportProgress: true`, the worker sends messages of the form `{ id, stage, progress }` before the answer of a STEP file.
They have no `result`, so the page can tell them apart. There is at most one every 50 ms, and a small file is often ready
before the first one. Files of the other formats send none.

```js
started.addEventListener('message', ({ data: { id, result, progress } }) => {
    if (result === undefined) {
        progressBar.value = progress // from 0 to 1
        return
    }
    pending.get(id).resolve(result)
    pending.delete(id)
})
```

When the browser cannot load the worker or the modules of a reader, the worker fires an `error` event, and the files that
are still waiting get no answer. This can happen before the first file, because the worker loads the STEP reader in advance.
Start a new worker then, as in the example. Some browsers, such as Chrome 153, never request a module again in the same
worker after it could not be loaded.

## Supported formats

| Format | Extensions | What the reader imports |
| --- | --- | --- |
| STEP | `.step`, `.stp` | Part 21 models with parts, assemblies, placements and colors. Optional wires and open-shell flags. |
| IGES | `.iges`, `.igs` | Standalone blocks and manifold solids. One child per supported solid in directory order. |
| BREP | `.brep` | ASCII topology versions 1–3. Placed meshes appear on the root in traversal order. |
| VRML | `.wrl`, `.vrml` | Static `IndexedFaceSet` meshes in VRML 1.0 ASCII and 2.0 UTF-8. |

### IGES solids

The reader accepts 80-column records for blocks (type 150) and manifold solids (type 186). It supports
closed shells with explicit edge loops, lines and B-spline curves on planes and B-spline surfaces.
It applies transformations, names, face colors and model units. Loose surfaces, subfigure instances,
Boolean construction trees and trims defined only by parameter-space curves are outside this subset.

### ASCII BREP assemblies

The reader traverses nested compounds, solids, shells and faces with line, circular or elliptical edges
on analytic surfaces. Repeated occurrences share a triangulation and receive independent output arrays.
The reader rebuilds triangles from spatial geometry. Binary files, mesh-only shapes and edges defined
only by parameter-space curves are unsupported. Isolated wires and vertices contribute no triangles.

See [Exchange readers](source-layout.md#exchange-readers) for the IGES and BREP transfer steps.

### VRML scenes

The reader supports `Coordinate` and `Coordinate3`, `Group` and `Separator`, `Transform`, and `DEF`/`USE`
instances. It applies placement to mesh positions and converts diffuse material colors from sRGB to
linear RGB. Appearance can precede or follow geometry. Supply `params.fileName` for fallback labels.

The reader splits each polygon into a triangle fan. For concave polygons, some triangles may extend
outside the polygon. Deflection settings have no effect on VRML meshes.

The reader skips unsupported content, never fetches external resources and returns `success: false`
for invalid or empty geometry. Unsupported features include textures, animations, scripts, `PROTO`,
primitive solids, lines and points, per-face and per-vertex color and normal indexing, and `scaleOrientation`.

## Readers

Import the readers from `'trislate'`. The first argument to `ReadFile` is a case-insensitive extension
without the leading dot, such as `'step'` or `'IGS'`. An unknown format returns `{ success: false }`.

| Call | Result |
| --- | --- |
| `await ReadFile(format, bytes, params, options)` | Selects the reader by format and always returns a promise. |
| `await ReadStepFile(bytes, params, options)` | STEP result. The instance API `new StepImporter().read(bytes, params, options)` takes the same arguments. |
| `await ReadIgesFile(bytes, params, options)` | IGES solid result. |
| `await ReadBrepFile(bytes, params, options)` | ASCII BREP result. |
| `ReadVrmlFile(bytes, params)` | VRML result, returned synchronously. |

- `bytes` accepts text, an `ArrayBuffer`, or a view such as a Node.js `Buffer`, `Uint8Array` or `DataView`.
  Only the bytes in the view's range are read.
- `params` controls units, tessellation and VRML fallback labels.
- `options` controls [optional geometry](#optional-geometry), [STEP recovery](#step-recovery) and [worker execution](#progress-and-workers).

Both optional arguments default to `null`. To pass only `options`, use `null` for `params`.

## Use the result

Check `model.success` before using the geometry. A failed import may include a message in `model.error`.
If your application needs triangles, check the meshes too. For example, a STEP file can contain only wires.

On success, `model.root` is the top node of the model tree. Each node has a `name`, a `children` array
and a `meshes` array of zero-based indices into `model.meshes`. To draw a particular node, look up each
of its mesh indices and repeat for its children. To draw the entire model, iterate over `model.meshes`
once. Mesh positions already include occurrence placement.

| Mesh field | How to use it |
| --- | --- |
| `name` | Label the mesh in a viewer. |
| `attributes.position.array` | Read three consecutive numbers per vertex, in XYZ order. |
| `attributes.normal.array` | Use these optional XYZ vectors for shading, in vertex order. |
| `index.array` | Read three zero-based vertex indices per triangle. |
| `color` | Use this optional RGB value as the mesh's default color. |
| `brep_faces` | Map triangle indices to source faces and their color overrides. Empty for VRML. |

### Select a face from a triangle

A viewer usually reports the index of the triangle under the pointer. To select the whole face,
find the range containing that zero-based triangle index in the picked mesh.

```js
const face = mesh.brep_faces.find(({ first, last }) => first <= triangleIndex && triangleIndex <= last)

if (face) {
    // slice() stops just before the end position. Include the last triangle by going one past it.
    const indices = mesh.index.array.slice(3 * face.first, 3 * (face.last + 1))
    const color = face.color ?? mesh.color
    console.log(indices, color)
}
```

Both endpoints are inclusive. Multiply by three to access the triangle's entries in the index array.
A face with `last < first` has no triangles. A face's linear RGB color overrides the mesh color,
including on placed parts. A `null` override means the mesh color applies.

In a STEP compound, each body keeps its own surface color. The color of the enclosing
representation supplies a default for bodies without a color. This also applies when the
product links to a separate representation for its solids. Moving a presentation container
before the style it references leaves the individual body colors unchanged.

The [import worker](#read-files-in-a-worker) returns binary geometry arrays. For a worker of your own, the
[transfer helpers](browser-import-cache.md#binary-worker-output) pack ordinary arrays into transferable buffers.

## Rendering with Three.js

Browse the [STEP](https://sunbox.github.io/Trislate/step/), [WRL](https://sunbox.github.io/Trislate/wrl/),
[IGES](https://sunbox.github.io/Trislate/iges/) and [BREP](https://sunbox.github.io/Trislate/brep/) galleries in a WebGL 2 browser.
Choose **Open model** or drop a file on any page. The gallery reads your file locally in a worker and places it above the examples.
Closing it releases its geometry. A failed import keeps the previous model available.

Drag to orbit, scroll to zoom and turn on **Wireframe** to see triangle edges. **Model details** shows file size, bounds and CAD face count.
Import time measures the reader call, excluding downloads, worker startup and drawing.
The gallery loads example files from GitHub Pages as you scroll. It stores only your theme preference in local storage.
The browser loads Trislate 1.3.3, Three.js 0.188.0 and its viewer helpers from jsDelivr.

Try the focused [CAD colors](https://sunbox.github.io/Trislate/examples/three/colors.html),
[face picking](https://sunbox.github.io/Trislate/examples/three/picking.html) and
[assembly](https://sunbox.github.io/Trislate/examples/three/assembly.html) examples.
See [example sources and model origins](https://github.com/SunboX/Trislate/tree/main/examples) for local setup.
You can also open [three.html](examples/three.html) locally. This standalone viewer starts with an embedded VRML model.

The [README example](../README.md#threejs) converts each mesh into a Three.js `BufferGeometry`.
Keep the index order so a raycast's `faceIndex` still maps to the [original CAD face](#select-a-face-from-a-triangle).
Use the supplied normals when present. For meshes without normals, the viewer uses flat shading.

### Preserve mesh and face colors

Trislate returns linear RGB triples. For a mesh with a color, use `new THREE.Color().fromArray(mesh.color)`. To draw a face
in a different color, assign a material to its range of indices. For example, given a face with a
color override and a material array whose second entry uses that color, the group for that face is

```js
const start = 3 * face.first
const count = 3 * (face.last - face.first + 1)
// Material slots start at zero, so 1 selects the second material.
geometry.addGroup(start, count, 1)
```

Face ranges include the last triangle. Skip empty ranges and cover the remaining triangles with
the default mesh material. The [viewer source](examples/three.html) handles both uncolored faces and
meshes without any face records. Use [blue-block.step](../test/testfiles/step-scenes/blue-block.step)
to check that one face has a lighter color than the rest of the block.

### Frame the entire assembly

Add the Three.js meshes to one `THREE.Group`. Trislate already places the vertices in model space,
so centering each geometry separately would move all the parts to the same point. Fit the camera
to the whole group after loading.

```js
const bounds = new THREE.Box3().setFromObject(group)
const sphere = bounds.getBoundingSphere(new THREE.Sphere())
const vertical = THREE.MathUtils.degToRad(camera.fov / 2)
const horizontal = Math.atan(Math.tan(vertical) * camera.aspect)
// Fit the tighter angle, then move the camera 10% farther away to leave a margin.
const distance = 1.1 * sphere.radius / Math.sin(Math.min(vertical, horizontal))
// Orbit around the assembly even if its center is far from the origin.
controls.target.copy(sphere.center)
camera.position.set(1, 0.95, 1).setLength(distance).add(sphere.center)
camera.near = sphere.radius / 1000
camera.far = distance * 100
camera.updateProjectionMatrix()
controls.update()
```

The viewer uses the smaller of the horizontal and vertical fields of view to fit the sphere,
including on narrow screens. It releases the previous model's geometries and materials when you open another file.

## Units and tessellation

Set `params.linearUnit` to `millimeter` (the default), `centimeter`, `meter`, `inch` or `foot`.
STEP and IGES convert the declared file units to the requested unit. VRML starts in meters.
BREP has no unit declaration, so coordinates and absolute tolerances stay in the model's own units.
The importer calculates in the requested unit. In meters, parts of about 1 mm can lose small faces, so
import them in millimeters and scale the scene instead.

For STEP, IGES and BREP, linear deflection controls the distance tolerance when approximating curves
and surfaces. Angular deflection limits the change in direction during sampling. Smaller values
generally produce denser meshes. For example, to request an absolute tolerance of 0.05 mm, use

```js
const model = await ReadFile('step', bytes, {
    linearUnit: 'millimeter',
    linearDeflectionType: 'absolute_value',
    linearDeflection: 0.05
})
```

| Parameter | Default | Meaning |
| --- | --- | --- |
| `linearDeflectionType` | `bounding_box_ratio` | Multiply the mean of the three bounding box dimensions by `linearDeflection`. Choose `absolute_value` for a fixed distance in the output unit. |
| `linearDeflection` | `0.001` | Absolute distances must be at least `1e-7` in the output unit. In ratio mode, a computed distance below that threshold selects one millimeter. |
| `angularDeflection` | `0.5` | Angle in radians, with a minimum of `1e-12`. |

STEP unit and mode names are case-sensitive. Unknown strings select the defaults. The reader also
accepts UTF-8 names in an `ArrayBuffer`, `Uint8Array`, `Uint8ClampedArray` or `Int8Array`.
Incompatible name types cause a `BindingError` before file processing.

An invalid deflection causes the STEP reader to reject with a `RangeError` when a top-level shape
reaches the mesher. Ratio mode skips shapes with empty bounds before checking the angle. If no
top-level shape transfers, the reader returns `{ success: false }`.

## Optional geometry

Pass these flags in `options`, the fourth argument to `ReadFile` or the third argument to a solid reader.

- **Surface normals** — `includeSurfaceNormals: true` adds `attributes.surfaceNormal.array` to STEP,
  IGES and BREP meshes. These normals follow the underlying curved surfaces and share the vertex
  order of the triangle-based `attributes.normal.array`.
- **Open shells** — `includeOpenShellFlags: true` marks STEP meshes owned by an `OPEN_SHELL` with
  `openShell: true`. A viewer can use this to outline exposed sheet edges.
- **Wires** — `includeWires: true` exports finite curves from STEP geometric sets and bounded edges
  from edge-based wireframe models. Each edge runs between its topological vertices.

With wires enabled, `model.lines` appears when there are lines to export. Each line stores XYZ triplets
in `attributes.position.array` and endpoint index pairs in `index.array`. Each pair draws one segment.
When a product has a solid, curves from a related, otherwise unassigned curve-only representation
carry `auxiliary: true`. You can exclude those lines from display and camera bounds. Surface triangles
remain in `model.meshes`.

## STEP recovery

By default, the reader retains complete records around malformed records, truncated section endings
and unresolved references. It can transfer an explicit shape representation even if the product
metadata chain is damaged. Check `model.diagnostics` for the processing stage, message and available
source offset or entity ID. Recovered geometry can be incomplete. The reader omits faces missing
required supporting geometry and vertices missing coordinates.

Pass `{ recover: false }` in `options` for strict STEP syntax and reference linking. Non-finite mesh
positions or normals cause a failed import with an error message.

## Progress and workers

STEP imports run serially by default. Use [`onProgress`](#follow-the-progress) to track the import from 0 to 1.
Set `parallelMesh` to distribute the meshing stage across browser workers. To keep a whole import off the page,
use the [import worker](#read-files-in-a-worker).

```js
import { ReadStepFile } from 'trislate'

const model = await ReadStepFile(bytes, null, {
    onProgress: ({ stage, progress }) => console.log(stage, progress),
    parallelMesh: {
        workerCount: 3,
        includeCaller: true,
        onLaneReport: ({ lostWorkers }) => console.log('Workers lost', lostWorkers)
    }
})
```

With `includeCaller: true`, the calling thread counts toward the requested worker count. This example
uses up to two workers and the caller. If workers cannot start, the caller finishes the pending jobs.
See the [worker options](../src/api/types.mjs) for custom workers and scheduling.

### Follow the progress

`progress` starts at 0, never decreases and is 1 at the end of a successful import. Every stage, and every step of the long
`mesh` stage, has a fixed share that follows the time it takes with typical component models. The value therefore grows about
evenly, and you can show it directly in a progress bar. The [measurements](plans/2026-12-24-import-progress-1.3.0.md) show how
close it is to the elapsed time.

| Field | Meaning |
| --- | --- |
| `progress` | Share of the import that is done, from 0 to 1. |
| `stage` | `decode`, `parse`, `link`, `semantic`, `mesh` or `serialize`. `mesh` takes about 95% of the time. |
| `state` | `start`, `progress` or `finish` of the stage. |
| `message` | Short English description of the step, for example `Meshed 120 of 834 faces`. |
| `completedFaces`, `totalFaces` | Faces with a finished mesh and all faces, once their number is known. |

A STEP import blocks its thread, so a callback on the page cannot redraw a progress bar. Read the file in a
[worker](#read-files-in-a-worker) and set `reportProgress` instead.
