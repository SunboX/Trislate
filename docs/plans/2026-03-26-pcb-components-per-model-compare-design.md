# PCB Components Per-Model Compare Page Design

> This plan records the original inputs, commands and acceptance criteria. For a new run, use the [generated STEP scenes](evidence/README.md#retired-step-inputs-and-tests) and establish a fresh baseline.

**Date:** 2026-03-26

**Goal:** Select a component through a shareable query string such as `?model=box.step`.

## Current State

The original comparison rendered every model in the archived component gallery (`79b3499ecd01:test/testfiles/pcb-components`) through both `src` and the baseline WASM importer.

The model list renders one gallery card per manifest entry but does not expose direct links into a per-model compare view.

## Chosen Approach

Use a single entry point and read a `model` query parameter. When the parameter is present, the page will filter the loaded manifest down to the matching file name and render only that comparison section. When the parameter is absent, the page keeps the current full-gallery compare behavior.

This avoids creating or generating one HTML file per component while still producing stable, shareable URLs for individual compare pages.

## URL Contract

- Parameter: `model`
- Value: manifest `fileName`, for example `box.step`
- Match behavior: exact match against `models-manifest.json`
- Missing parameter: render all models
- Unknown parameter: show a clear local error state instead of silently falling back

## UX Changes

- In single-model mode, the hero should reflect that the page is comparing one selected component.
- The displayed model count should be `1`.
- The page should expose a navigation link back to the full compare gallery.
- The main PCB gallery should expose a direct compare link for each component so the per-model URL is discoverable without manual editing.

## Testing

Check that the view accepts a model name, filters the manifest and emits a working link for each component. Verify missing and unknown names separately.
