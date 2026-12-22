# WebAssembly bridge and geometry kernel upgrade

This June 9, 2026 plan covers two independent changes. The first reduces the cost of moving geometry between WebAssembly and JavaScript. The second evaluates whether the existing meshing diagnostics can run against an updated geometry kernel.

## Baseline

The initial `npm run test:src` run stopped after the archived component comparison (`79b3499ecd01:test/src/compat/pcb-components-analytic-parity.test.mjs`) reported a pre-existing mismatch in toroidal corner-blend spans for an 0805 component. Report that failure separately from the bridge and viewer checks.

## Geometry transfer

1. Add contract tests for the input byte copy, typed geometry buffers, mesh counts, bounds, face spans and compact color runs. Run them on the unchanged bridge to confirm they detect the missing behavior.
2. Copy the input `Uint8Array` in bulk. Return typed position, normal and index arrays together with the counts and bounds.
3. Preserve `brep_faces` by default. When a caller sets `includeBrepFaces` to `false`, omit the full face list and return counts and compact `brep_face_runs`. Each run groups consecutive triangles that share the same effective color.
4. Collect presentation styles for the placed shapes. Resolve face colors from these styles and retain the existing label color as a fallback.
5. Update both renderers to accept compact runs and fall back to `brep_faces`. Reuse compatible typed index buffers.
6. Run the bridge contract checks, viewer tests and `git diff --check`. Exercise both modes with a working WebAssembly build when available. Keep unrelated JavaScript import behavior and comparison tests unchanged.

## Kernel upgrade

The proposed upgrade required the existing mesh trace events to remain available. The evaluation applied the tracing changes in chronological order to a candidate revision of the kernel. The proposed upgrade required a working build with diagnostics enabled.

The first change conflicted in the mesher and the curve evaluation code. In the candidate, a curve associated with a topological edge inherits its evaluation methods from a transformed curve. Those methods are final. The earlier diagnostics added trace points by overriding those methods, so resolving the textual conflicts alone would have lost instrumentation.

The evaluation stopped at that conflict. The original kernel revision remained in use. A future upgrade needs a trace point in the shared evaluation path or at its call sites.

## Acceptance criteria

- Contract checks cover bulk byte transfer, typed buffers, metadata and compact face runs.
- Existing callers receive the full face spans. Callers opting out can still render the same triangle colors using the compact runs.
- Both viewers consume either representation and retain compatible typed buffers.
- Verification reports distinguish the bridge and viewer changes from the incomplete kernel upgrade.
