# <img src="brand/trislate.svg" width="205" alt="Trislate"> Documentation

**[Documentation site](https://sunbox.github.io/Trislate/docs/)** · [Live viewer](https://sunbox.github.io/Trislate/) · [Runnable examples](../examples/) · [Project overview](../README.md)

Trislate reads STEP models, IGES solids, ASCII BREP assemblies and VRML meshes in JavaScript.
Use the indexed triangles directly in a renderer or inspect the parts and faces in Node.js.

## Try a model

Open the [live viewer](https://sunbox.github.io/Trislate/) and turn on **Wireframe** to see how triangles form the sample.
To try an assembly, download [gear-array.step](../test/testfiles/step-scenes/gear-array.step) and choose **Open model**.
You should see five gears. The browser processes your file locally.

| Start with | What you'll build |
| --- | --- |
| [Node.js quick start](../README.md#quick-start) | Count the faces and triangles in each mesh of a STEP file. |
| [Browser file picker](importing.md#open-a-local-file-in-the-browser) | Read a local file in one HTML page using jsDelivr. |
| [Three.js viewer](examples/three.html) | Turn meshes into a scene with orbit controls, face colors and a camera that fits the assembly. |

For an example application, open [ECAD Forge](https://ecadforge.app/).
Its 3D view shows circuit boards with STEP and WRL models of the components and reads the STEP files with Trislate. The [source code](https://github.com/SunboX/ecadforge_app) is on GitHub.

## Import and display CAD files

| Task | Guide |
| --- | --- |
| Choose a reader | Check [supported formats and limits](importing.md#supported-formats), then pass file contents to [`ReadFile` or a format-specific reader](importing.md#readers). |
| Find a part | Follow the [assembly tree](importing.md#use-the-result) from a named node to its mesh indices. |
| Draw an assembly | [Frame all parts together](importing.md#frame-the-entire-assembly) to preserve their relative positions. |
| Highlight a surface | [Map a picked triangle to its CAD face](importing.md#select-a-face-from-a-triangle) and [apply its color](importing.md#preserve-mesh-and-face-colors). |
| Set mesh detail | Choose [units and tessellation tolerances](importing.md#units-and-tessellation) and request [surface normals, open-shell flags or wires](importing.md#optional-geometry). |
| Handle damaged STEP files | Read [recovery diagnostics](importing.md#step-recovery) or enable strict parsing. |

## Work with large models

- [Host the modules yourself](importing.md#host-the-modules-yourself) to serve the reader and its worker from your own site.
- [Report progress and distribute STEP meshing](importing.md#progress-and-workers) across browser workers.
- [Transfer geometry buffers](browser-import-cache.md#binary-worker-output) from a worker to the viewer.
- [Cache imported models in IndexedDB](browser-import-cache.md#reusable-apis) and [manage storage](browser-import-cache.md#storage-policy) across visits.

## Develop Trislate

- [Build and test a checkout](source-layout.md#development), explore the [source layout](source-layout.md#javascript-importer) and regenerate the [test scenes](../test/testfiles/README.md).
- Profile imports in [Node.js](performance-tooling.md#node-measurements) or [Chrome](browser-benchmarking.md#chrome-profile).
- Review the [numerical methods and notices](numerical-compatibility.md) and [test coverage by feature](plans/2026-12-21-generated-test-coverage.md#what-to-check).
- Browse the [dated plans](plans/) for design decisions, including [how edge sampling terminates on damaged curves](plans/2026-12-22-edge-sampling-termination.md),
  [how the tips of turned faces are drawn](plans/2026-12-25-tips-of-turned-faces-1.3.3.md) and
  [how tubes without a seam are closed](plans/2026-12-25-tubes-without-a-seam-1.3.3.md).
