# <img src="../docs/brand/trislate.svg" width="205" alt="Trislate"> Examples

**[Browse examples](https://sunbox.github.io/Trislate/examples/)** · [Model gallery](https://sunbox.github.io/Trislate/) · [Documentation](https://sunbox.github.io/Trislate/docs/)

Start with your own STEP, WRL, IGES solid or ASCII BREP file. The browser examples read it locally.
To try a sample, [download the planetary drive](https://sunbox.github.io/Trislate/models/planetary-drive.step)
or pick another model in the [gallery](https://sunbox.github.io/Trislate/).

## JavaScript

| Try it | What to look for | Source |
| --- | --- | --- |
| [Inspect a local file](https://sunbox.github.io/Trislate/examples/browser/) | Open a file, count its triangles and expand its assembly tree without a renderer. | [HTML](browser/index.html) |
| Inspect in Node.js | Print the meshes, faces and triangles of an assembly. | [inspect.mjs](node/inspect.mjs) |
| Export to OBJ | Write the placed vertices and indexed triangles of each mesh to standard output. | [to-obj.mjs](node/to-obj.mjs) |

Copy the two Node.js scripts into your project and run them with Node.js 20.6 or newer.
Replace `assembly.step` with the path to your file. Choose a new output name because shell redirection replaces existing contents.

```sh
npm install trislate
node inspect.mjs assembly.step
node to-obj.mjs assembly.step > assembly.obj
```

The OBJ example exports geometry only. It offsets each mesh's zero-based vertex indices to produce a single one-based OBJ index space.
From a repository checkout the scripts load the importer modules directly.

## Three.js

The [shared viewer](three/viewer.mjs) loads the sample assembly, fits the camera and prepares the indexed geometry.
Each example adds one interaction. Use **Open model** on any page to try your own file.

| Live example | Try this | Source |
| --- | --- | --- |
| [CAD colors](https://sunbox.github.io/Trislate/examples/three/colors.html) | Switch between face colors, a neutral material and wireframe. | [HTML](three/colors.html) · [JavaScript](three/colors.mjs) |
| [Face picking](https://sunbox.github.io/Trislate/examples/three/picking.html) | Click a triangle to highlight the CAD face that contains it. For VRML, select an individual triangle. | [HTML](three/picking.html) · [JavaScript](three/picking.mjs) |
| [Assembly parts](https://sunbox.github.io/Trislate/examples/three/assembly.html) | Isolate one part, then restore the assembly to see where it fits. | [HTML](three/assembly.html) · [JavaScript](three/assembly.mjs) |

For a single HTML file with an embedded model, download the [standalone viewer](../docs/examples/three.html).
The browser examples load Trislate 1.3.0 from jsDelivr. The 3D views also load Three.js 0.188.0 and OrbitControls.
The gallery and Three.js pages fetch their sample files from the site serving the page.

## Example application

[ECAD Forge](https://ecadforge.app/) opens Altium, KiCad, Gerber and CircuitJSON designs in the browser.
Its 3D view places STEP and WRL models of the components on the board and reads the STEP files with Trislate.
The [source code](https://github.com/SunboX/ecadforge_app) is on GitHub.

## Run the site locally

From the repository root, build into a fresh output directory and serve it over HTTP.

```sh
node tools/demo/build.mjs
python3 -m http.server 8000 --bind 127.0.0.1 --directory _site
```

Open [the examples](http://127.0.0.1:8000/examples/) or [the gallery](http://127.0.0.1:8000/).
For another build, pass an unused directory to the build command and serve that directory.
The [gallery generators](../tools/demo/) create the STEP assemblies, IGES solids and BREP models.
The other STEP and WRL models come from the [generated test scenes](../test/testfiles/README.md).
The [project license](../LICENSES/GPL-3.0-or-later.txt) covers the example code and downloadable gallery models.
