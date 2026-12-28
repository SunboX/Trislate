# ![Trislate — CAD in. Triangles out.](./docs/brand/trislate-banner.svg)

[![AI-assisted PRs welcome](https://img.shields.io/badge/AI--assisted_PRs-welcome-brightgreen)](https://github.com/SunboX/Trislate/blob/main/AI_POLICY.md)

**Trislate turns CAD files into indexed triangle meshes in the browser or Node.js.** Open STEP models, IGES solids, ASCII BREP assemblies and VRML meshes locally. The importer runs in pure JavaScript with zero runtime dependencies.

**[Live demo](https://sunbox.github.io/Trislate/)** · [Examples](https://sunbox.github.io/Trislate/examples/) · [Documentation](https://sunbox.github.io/Trislate/docs/) · [npm](https://www.npmjs.com/package/trislate) · [Release 1.3.3](https://github.com/SunboX/Trislate/releases/tag/v1.3.3) · [Node.js](#quick-start) · [Browser via jsDelivr](#browser-via-jsdelivr) · [Three.js](#threejs) · [Formats](docs/importing.md#supported-formats) · [API](docs/importing.md#readers)

## What you can build

- **Assembly viewers.** Let users find a part by name in a STEP assembly and isolate it in the scene.
- **Inspection tools.** Map a clicked triangle back to its CAD face to highlight the whole surface or inspect its color.
- **Preview generators.** Choose coarser meshes for thumbnails and finer ones for close-ups.

For an example application, open [ECAD Forge](https://ecadforge.app/). It shows Altium, KiCad, Gerber and CircuitJSON designs in the browser.
Its 3D view displays STEP and WRL models of the components and reads the STEP files with Trislate. The [source code](https://github.com/SunboX/ecadforge_app) is on GitHub.

## Quick start

Install [Trislate from npm](https://www.npmjs.com/package/trislate). The package contains the plain ES modules that you find in [`src/`](src/) and the guides. It runs in Node.js 20, Chrome 110, Edge 110, Firefox 115, Safari 16.4 and all later versions.

```sh
npm install trislate
```

Save this Node.js example as `inspect.mjs`. It counts CAD faces and triangles in each mesh.

```js
import { readFile } from 'node:fs/promises'
import { ReadFile } from 'trislate'

// process.argv[2] is the path after the script name. Node reads the bytes and Trislate turns them into meshes.
const bytes = await readFile(process.argv[2])
const model = await ReadFile('step', bytes)

if (!model.success) {
    throw new Error(model.error ?? 'Could not read the STEP file')
}

for (const mesh of model.meshes) {
    // One CAD face can span many triangles. Each triangle uses three vertex indices.
    const faces = mesh.brep_faces.length
    const triangles = mesh.index.array.length / 3
    console.log(`${faces} faces, ${triangles} triangles`)
}
```

Run it with your own STEP file, replacing `part.step` with its path.

```sh
node inspect.mjs part.step
```

Try the [gear from the banner](test/testfiles/step-scenes/gear.step). The script prints `72 faces, 280 triangles`.

## Browser via jsDelivr

Save this as `index.html` and open it in a browser. The page loads Trislate 1.3.3 from jsDelivr and
turns a VRML square into two triangles. You can try it without npm, a build step or a CAD file.

```html
<!doctype html>
<meta charset="utf-8">
<title>Trislate in the browser</title>
<output>Loading Trislate…</output>

<script type="module">
    import { ReadFile } from 'https://cdn.jsdelivr.net/npm/trislate@1.3.3/src/index.mjs'

    // Each group of three numbers is a corner (x, y, z).
    // coordIndex connects corners 0 through 3 in order. The -1 ends the polygon.
    const square = `#VRML V2.0 utf8
Shape {
    geometry IndexedFaceSet {
        coord Coordinate { point [0 0 0, 1 0 0, 1 1 0, 0 1 0] }
        coordIndex [0, 1, 2, 3, -1]
    }
}`
    const model = await ReadFile('wrl', square)
    const output = document.querySelector('output')
    if (model.success) {
        output.textContent = `${model.meshes[0].index.array.length / 3} triangles`
    } else {
        output.textContent = model.error ?? 'Could not read the square'
    }
</script>
```

To try your own model, [open a local file in the browser](docs/importing.md#open-a-local-file-in-the-browser).
The browser downloads the JavaScript modules from jsDelivr and processes the file locally.
You can also [host the modules yourself](docs/importing.md#host-the-modules-yourself).

## Three.js

Explore the [STEP planetary drive](https://sunbox.github.io/Trislate/step/), [WRL sculptures](https://sunbox.github.io/Trislate/wrl/),
[IGES solids](https://sunbox.github.io/Trislate/iges/) and [BREP radial engine](https://sunbox.github.io/Trislate/brep/).
Drag to rotate, scroll to zoom or download a sample. Choose **Open model** or drop your own file on any gallery page.
Your file stays in the browser.

Try the [Three.js examples](https://sunbox.github.io/Trislate/examples/) to highlight a face, inspect colors or isolate a part.
The [example sources](examples/) also show how to read an assembly in Node.js and export OBJ geometry.
For a single HTML file, download [the standalone viewer](docs/examples/three.html).

If you already have a Three.js `scene`, add the meshes from a successful `ReadFile` result.
This short example uses normal shading so you can see the surfaces without setting up lights.

```js
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.188.0/build/three.module.js'

const material = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide })
for (const mesh of model.meshes) {
    const geometry = new THREE.BufferGeometry()
    // Read three coordinates per vertex. The index tells Three.js which vertices form each triangle.
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.attributes.position.array, 3))
    geometry.setIndex(mesh.index.array)
    // Normals describe which way the surface faces. Three.js can calculate missing ones from the triangles.
    if (mesh.attributes.normal) {
        geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.attributes.normal.array, 3))
    } else {
        geometry.computeVertexNormals()
    }
    scene.add(new THREE.Mesh(geometry, material))
}
```

See [Rendering with Three.js](docs/importing.md#rendering-with-threejs) for CAD colors, camera framing and assembly placement.

## Next steps

The guides below are also installed in `node_modules/trislate/docs/`. Start with `importing.md` for the supported formats and reader options.

| Task | Guide |
| --- | --- |
| Draw a model | [Meshes, colors and assemblies](docs/importing.md#use-the-result) |
| Highlight a face | [Triangle lookup](docs/importing.md#select-a-face-from-a-triangle) |
| Set mesh detail | [Units and tessellation](docs/importing.md#units-and-tessellation) |
| Read files in a worker | [Import worker](docs/importing.md#read-files-in-a-worker) |
| Load large STEP files | [Progress and workers](docs/importing.md#progress-and-workers) |
| Reopen a model | [Browser caching](docs/browser-import-cache.md#reusable-apis) |
| Build and test | [Development](docs/source-layout.md#development) |

## License

Trislate is available under the [GNU GPL v3.0 or later](LICENSE.md). For proprietary applications, see [commercial licensing](COMMERCIAL-LICENSE.md).

Copyright (C) 2026 André Fiedler / SunboX. Preserve the [required notice](NOTICE) and [third-party notices](NOTICE.md) when redistributing Trislate.

## Example application

[ECAD Forge](https://ecadforge.app/) shows circuit boards in 3D with STEP and WRL models of their components. It reads the STEP files with Trislate, right in the browser.
The [source code](https://github.com/SunboX/ecadforge_app) is on GitHub.
