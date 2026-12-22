# Three Viewer Auto-Rotate Toggle Design

**Date:** 2026-03-24

**Goal:** Let users pause the automatic model rotation in the 3D viewer and manipulate the view manually with the mouse.

## Current State

The viewer rotates `mainObject` on every animation frame using the browser timestamp. It does not expose any camera or object interaction controls, so stopping the animation alone would leave the model static and non-interactive.

## Chosen Approach

Add a small fixed-position toggle button to the example UI and wire the viewer to Two modes:

- Auto-rotate enabled: preserve the existing animated demo behavior.
- Auto-rotate paused: stop updating the time-based object rotation and enable Three.js `OrbitControls` so users can rotate, pan, and zoom with the mouse.

This keeps the example behavior recognizable while adding a clear manual inspection mode without inventing custom pointer handling.

## UI And Interaction

- Add a fixed button near the existing status panel.
- Initial button label: `Pause Auto-Rotate`.
- When pressed, switch to manual mode and relabel the button to `Resume Auto-Rotate`.
- When resuming, disable manual controls again and continue the existing animation from the next frame.

## Implementation Notes

- Keep the current `three.min.js` global and load the matching non-module `OrbitControls.js` example helper.
- Create one `OrbitControls` instance bound to the existing camera and renderer element.
- Gate render-loop behavior with an `isAutoRotating` boolean.
- Call `controls.update()` every frame so damping and camera state stay in sync.

## Testing

- Replace the unconditional rotation assertion with checks for:
  - the toggle button markup
  - the `OrbitControls` dependency
  - conditional rotation logic driven by the auto-rotate flag
- Run `npm run test:src`.
