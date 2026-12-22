# Reference Meshing Trace Design

Add an optional trace to the diagnostic WebAssembly reader. Pair each retained 3D sample with the decisions that refined its face-local pcurve. The first difference in this sequence identifies where to investigate an incorrect mesh. Ordinary imports must keep their existing output and cost.

## Requirements

- The trace path must be opt-in and off by default.
- Expose trace data through the same module that runs the comparison import.
- The trace data must be filterable by edge id and face id so parity work can stay focused on failing `0805` families without hardcoding fixture ids in production code.
- The trace data must include both:
  - retained 3D curve-step decisions
  - face-local UV subdivisions needed to align parameters and refine pcurves on nonplanar surfaces
- The trace export must be stable enough for tests to assert on shape and selected retained parameter chains.

## Proposed API

Add one debug-only export alongside the existing `ReadStepFile` / `ReadIgesFile` / `ReadBrepFile` functions:

- `ReadStepFileWithTrace(buffer, params, traceOptions)`

This illustrative object uses local names for domain and parameter agreement. The coordinates and remaining points stand for values supplied by the trace.

```js
const result = {
    success: true,
    root,
    meshes,
    trace: {
        edges: [
            {
                edgeId: 6430,
                faceId: 6434,
                sameParam: true,
                matchingDomain: true,
                surfaceType: 'cylinder',
                walkSteps: [
                    {
                        phase: 'curve_walk',
                        currentParameter: 0,
                        candidateParameter: 0.333333333333,
                        midpointParameter: 0.166666666667,
                        angularCoefficient: 0.42,
                        deflectionCoefficient: 0.77,
                        accepted: true,
                        reason: 'accept'
                    }
                ],
                splitSteps: [
                    {
                        phase: 'pcurve_split',
                        firstParameter: 0.603083333,
                        lastParameter: 0.801833333,
                        insertedParameter: 0.702458333,
                        uv0: [u0, v0],
                        uv1: [u1, v1],
                        uvMid: [um, vm]
                    }
                ],
                finalParameters: [0, 0.333083333, 0.603083333, 0.801833333, 1],
                finalPoints: [[x, y, z], ...remainingPoints]
            }
        ]
    }
}
```

## Sampling stages

- At edge initialization, record whether the 3D curve and pcurve share their parameter interval and parameterization.
- During tangential deflection sampling, record the candidate parameter, midpoint, coefficients and reason for accepting or rejecting the step.
- During face-local refinement, record each inserted parameter and its UV coordinates.
- At export, record the final parameter chain for each face that uses the edge.

## Constraints

- No fixture-specific logic in production code.
- No default tracing overhead for normal imports.
- No changes to existing `ReadStepFile` output when tracing is not requested.
- Keep the trace collector in the diagnostics module and expose it through the existing JavaScript interface.

## Verification

- Add a WebAssembly compatibility test for the new export shape and filtered edge selection.
- Call the diagnostic export from Node using `REFERENCE_DIAGNOSTIC_MODULE` from [the build resolver](../../tools/lib/reference-build.mjs).
- Trace the retained samples on the following `0805.step` edges.
  - linear-extrusion donor edge `5199`
  - open-cylinder shoulder edges `6430` and `5614`
- Feed those traces back into the `src` parity tests before further meshing fixes.
