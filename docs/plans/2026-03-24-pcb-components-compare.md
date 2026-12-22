# PCB Components Compare Page Implementation Plan

**Goal:** Add a paired view that renders each PCB model through both `src` and the WebAssembly reader in separate cards for direct visual comparison.

**Architecture:** Read each PCB model from the manifest and give the same bytes to both readers. Initialize the reference reader with its matching WebAssembly binary. Give each reader a separate card and draw the visible cards in one WebGL context using viewport and scissor rectangles.

**Tech Stack:** Plain HTML, CSS, browser ESM, Three.js global build, Three.js `OrbitControls`, `src` ESM importer, a WebAssembly loader, Node test runner

---

### Task 1: Specify the comparison contract

Check that both readers load in the browser, receive identical input bytes and use the same viewport and scissor settings. If one import fails, the other result should remain visible.

### Task 2: Implement the paired view

**Step 1: Build the compare page shell**

Add:
- page header describing the two import paths
- one comparison section per manifest entry
- one `src` card and one `WASM` card per model
- small per-model comparison summary text

**Step 2: Load both importers**

Implement:
- `src` loader through `src/index.mjs`
- WebAssembly reference loader with the same `ReadStepFile` contract
- shared card creation and metadata rendering
- per-card local error handling

**Step 3: Keep the shared renderer**

Reuse the same single-renderer viewport/scissor technique so the comparison page remains stable with many previews.

### Task 3: Verify browser behavior

Run `npm run test:src` for importer coverage and check the browser view separately.

Expected:
- both importers render cards for each model
- page stays interactive without WebGL context loss
- comparison summary reflects card metadata
