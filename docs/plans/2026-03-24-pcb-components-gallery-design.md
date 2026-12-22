# PCB Components Gallery Design

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

**Date:** 2026-03-24

**Goal:** Add a browser view that renders every model in the selected gallery as its own interactive preview card with model metadata below it.

## Current State

The original example used a reusable Three.js viewer and a dedicated component gallery (`79b3499ecd01:test/testfiles/pcb-components`) folder containing STEP component samples. There is no browser-safe way to enumerate those files dynamically at runtime from a static site.

## Chosen Approach

Generate the current [model manifest](../../test/testfiles/models-manifest.json) with `npm run generate:model-manifest`. The gallery fetches it on page load and opens `step-scenes` by default. The gallery creates one card per model, imports each file through `ReadStepFile`, renders it in a small Three.js viewport and derives summary statistics from the imported mesh payload.

This keeps the runtime simple, avoids server-specific directory listing assumptions, and lets newly added models appear automatically after the manifest is regenerated.

## Example Structure

- The browser fetches the manifest, imports the models and computes metadata for each card.
- `test/testfiles/models-manifest.json` lists the generated scenes and retained test folders.
- `tools/generate-model-manifest.mjs` scans supported model files and writes the manifest in deterministic order.

## Viewer Behavior

- Each model gets its own card with a dedicated canvas.
- Cards use `OrbitControls` for manual rotation, zoom, and pan.
- Auto-rotation stays disabled at all times.
- Each viewer fits the camera to the imported model bounds so parts of different sizes remain legible.
- Load failures stay local to the affected card and should not block the rest of the gallery.

## Metadata

Each card should display human-readable facts derived from the imported result:

- model name
- file type/extension
- mesh count
- triangle count
- vertex count
- unique colors used
- number of colored face spans
- top-level hierarchy count
- bounding-box size
- detected mesh names or other notable labels when available

The initial version should stay on the public `src/index.mjs` API and derive metadata from the compatible result payload instead of reaching into internal parser modules for deeper document details.

## Testing

Verify that the browser uses the public module, reads the generated manifest and provides manual orbit controls. Regenerate the manifest after adding or removing inputs and check that its order stays deterministic.
