# PCB Components Per-Model Compare Implementation Plan

See the [design for per-model comparison](2026-03-26-pcb-components-per-model-compare-design.md).

**Goal:** Add shareable per-component compare URLs to the PCB component examples while keeping one shared compare implementation.

**Architecture:** Extend the existing manifest-driven compare page to accept a `model` query parameter, narrow the rendered sections to the matching manifest entry, and adapt the hero copy for single-model mode. Surface the feature from the main gallery with direct compare links and keep all behavior covered by example-source tests.

**Tech Stack:** ESM browser modules, DOM APIs, Three.js examples, Node test runner

---

### Task 1: Verify model selection

Check that `URLSearchParams` resolves the `model` parameter and that the browser filters the manifest to one matching entry. Verify the link on each component.

### Task 2: Implement per-model filtering

Add a small query-parameter parser, resolve the selected manifest entry by `fileName`, and render only the matching comparison section when present. Update the compare-page hero text and provide a visible link back to the full compare gallery in single-model mode. Keep the all-model path unchanged when no parameter is provided.

### Task 3: Link each component to its comparison

Add a per-card compare link using the manifest file name as the query value. Keep the card layout aligned with the existing example visual language.

### Task 4: Verify the workflow

Check individual model links, the complete list and the error for an unknown name. Run `npm run test:src` to verify importer behavior.
