# PCB Components Compare Page Design

**Date:** 2026-03-24

**Goal:** Add a second PCB components example page that renders every local model through the JavaScript reader and the WebAssembly reference reader so their output can be compared directly.

## Current State

The original browser view renders the manifest-driven gallery with the plain JavaScript `src` importer. The page already uses a shared WebGL renderer so dozens of cards can stay interactive without exhausting browser WebGL contexts.

Use a matching WebAssembly loader and binary. Both readers expose `ReadStepFile` to the browser.

## Chosen Approach

Add a dedicated compare page rather than overloading the current gallery. Each model will render as a comparison section containing:

- a `src` card
- a `WASM` card
- a compact comparison summary above the pair

This keeps the existing gallery focused, makes the compare view explicit, and allows both importers to share the same model manifest and visual presentation patterns.

## Page Structure

A shared manifest defines the model order. The page loads both importers and applies the same styles to each pair.

## Rendering Strategy

- Keep a shared renderer approach for the compare page too.
- Render every preview card through a single WebGL context using viewport/scissor rectangles.
- Each card keeps its own Three.js scene, camera, and `OrbitControls`.
- Use the same geometry-to-Three mesh conversion and metadata formatting on both sides so differences come from the importer output, not the viewer implementation.

## Comparison UX

- One comparison section per model.
- A compact summary line above the pair highlights whether mesh count, triangle count, color count, and bounds match.
- Each card shows the importer label, model type, and the same per-card metadata already used in the `src` gallery.
- Failures should stay local: if one importer fails for a model, the other card should still render.

## Testing

- Assert that the new compare page exists.
- Check that both readers load and receive the same input bytes.
- Assert that it still uses the shared renderer path (`setScissorTest`, `setViewport`, `setScissor`).
- Run `npm run test:src`.
