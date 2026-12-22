# PCB Components Gallery Implementation Plan

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

**Goal:** Add a gallery that renders every local model in its own interactive Three.js preview card with derived metadata.

**Architecture:** Generate a deterministic JSON manifest from the [current STEP directory](../../test/testfiles/step-scenes), then load that manifest from a browser example composed of a small HTML shell, a dedicated stylesheet, and a module script. The module script imports the public `src` entry point, builds one isolated viewer per model with `OrbitControls`, and computes card metadata from the imported mesh payload.

**Tech Stack:** Plain HTML, CSS, browser ESM, Three.js global build, Three.js `OrbitControls`, Node.js filesystem script, Node test runner

---

### Task 1: Define the display contract

Check direct imports from `src/index.mjs`, access to the generated manifest and a working orbit control for each card.

### Task 2: Add Manifest Generation

**Files:**
- Create: `tools/generate-model-manifest.mjs`
- Create: `test/testfiles/models-manifest.json`
- Modify: `package.json`

**Step 1: Write the failing behavior into the generator contract**

Implement the generator so it:
- includes the generated STEP inputs in `test/testfiles/step-scenes/`
- keeps supported model files only
- emits deterministic sorted entries with name, relative path, and extension/type
- writes pretty JSON to `test/testfiles/models-manifest.json`

**Step 2: Run the generator**

Run `npm run generate:model-manifest`.
Expected: the manifest file is created or updated with the current folder contents.

**Step 3: Re-run and inspect**

Run `npm run generate:model-manifest`.
Expected: stable manifest output including all generated STEP scenes.

### Task 3: Build The Gallery UI

**Step 1: Write the browser example**

Implement:
- page shell and responsive card layout
- manifest fetch and per-model loading state
- one renderer, camera, scene, controls, and animation loop per card
- fit-to-bounds framing and local error handling
- metadata rendering from imported mesh data

**Step 2: Keep behavior aligned with the requirements**

Ensure:
- no auto-rotation
- mouse interaction stays inside each card
- model name and file type appear below the preview
- geometry, color, and hierarchy stats are visible

### Task 4: Verify the importer and browser behavior

Run `npm run test:src` and check that `npm run generate:model-manifest` reproduces the JSON for unchanged inputs. Check the browser behavior separately.

Expected:
- all manifest models render as separate cards
- each card supports mouse-driven orbit controls
- cards show model name, file type, and derived metadata
- failures, if any, stay isolated to the affected card
