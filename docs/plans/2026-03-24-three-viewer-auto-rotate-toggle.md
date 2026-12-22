# Three Viewer Auto-Rotate Toggle Implementation Plan

**Goal:** Add a toggle in the 3D viewer that pauses automatic rotation and enables mouse-driven manual viewing.

**Architecture:** Keep the existing animated viewer and status overlay, but introduce a second fixed-position control button plus a small auto-rotate state machine. When auto-rotation is paused, use Three.js `OrbitControls` to let the user manipulate the camera; when resumed, disable the controls and return to the original time-based animation path.

**Tech Stack:** Plain HTML, inline CSS, Three.js global build, Three.js `OrbitControls`, Node test runner

---

### Task 1: Lock The Example Contract With A Failing Test

Check the initial state, the toggle button and the link between automatic rotation and manual controls.

Update the viewer example to:
- load `OrbitControls.js`
- render a fixed `#rotation-toggle` button
- introduce an `isAutoRotating` flag
- enable `OrbitControls` only while auto-rotation is paused
- keep the existing rotating demo behavior when auto-rotation is active

### Task 2: Verify camera interaction

Expected:
- the button starts as `Pause Auto-Rotate`
- clicking it stops the automatic spin
- mouse drag rotates the view manually
- clicking again resumes automatic rotation
