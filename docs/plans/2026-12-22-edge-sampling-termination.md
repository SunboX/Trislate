# Edges with enormous control points

A damaged STEP file could keep the importer busy forever. One control point of a B-spline edge at 1E308 was enough.
Such an import now ends within milliseconds, either with a mesh or with an explicit error. All other models keep their exact output.

## Cause

[`TangentialDeflection`](../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs) places the points of a curved edge one after the other.
It shortens each step until the chord respects the permitted deflection and angle. Three situations kept it from reaching the end of the curve.

| Situation | Behavior before |
| --- | --- |
| The deflection is infinite because it depends on an overflowed bounding box, and the curvature is infinite too. | Their quotient is NaN. Step and parameter became NaN, and no further point was added. |
| The squared length of a chord overflows, which happens above about 1E154. | Its ratio to the limit is NaN or infinite. The step shrank until the square fitted, so the edge received points almost without end. |
| A fixed deflection is smaller than the rounding error of the points. | No chord passes the check. The steps fell below the parameter tolerance and the points piled up in one place. |

The WASM importer samples edges in the same way. It did not finish these imports within 20 seconds either.

## Rules

1. **Step without a value.** When the curvature gives no number, the walk along the curve keeps its previous step.
   This already applied to curves without measurable curvature.
2. **Limit that cannot be measured.** When the ratio of a chord to its deflection or angle limit overflows, this limit counts as just met.
   The other limit still applies.
3. **No progress.** The walk stops after more than 53 consecutive steps within one parameter tolerance.
   [`WalkProgress`](../../src/mesh/sampler/bspline/rails/working-tangential-curve.mjs) then drops the points placed since the last progress and keeps the ends of the remaining smooth parts of the curve.
   The usual refinement divides the intervals between them.

The number 53 comes from the number format. Short steps are normal in front of a kink, because every chord across the kink fails.
Each of them covers at least half of the remaining distance, and a binary64 number has 53 significant bits.

The rules only react to values that are not finite and to a standstill. They contain no coordinate limit. Ellipses use the same walk and are covered as well.

## Results

Two files of the lab did not finish before. Both have a control point at 1E308.

| File | Parameters | Before | Now |
| --- | --- | --- | --- |
| `12-2b-nurbs/Gn096.stp` | Defaults | 6 vertices, 5 triangles | Unchanged |
| `12-2b-nurbs/Gn096.stp` | Inch, 0.5 absolute, 0.3 rad | No end | Error for non-finite position or normal values |
| `12-2b-nurbs/Gn096.stp` | Inch, 0.001 of the bounding box, 0.5 rad | No end | 5 vertices, 4 triangles |
| `12-4-tolerance/N114.stp` | Inch, 0.001 of the bounding box, 0.5 rad | No end | Empty mesh, as with the defaults |

The error comes from the existing check of the finished mesh. All positions of this mesh are finite, and the largest coordinate is 1.5E306.
Its normals overflow because they are accumulated in single precision. Control points between 1E25 and 1E150 already led to the same error before.

## Checks

- All 2,894 STEP, IGES and BREP files of the lab were imported with the three parameter sets above. Of 8,682 results 8,679 are identical down to the sign of zero.
  The other three are the imports that did not end before.
- All 144 [stored digests](../../tools/perf/reference-digests.json) match.
- `npm test` passes all 6,389 tests.
- `Gn096.stp` and a plate with a spline hole were also imported with one control point at 19 and 20 different heights up to 1E308, each with five parameter sets.
  All 195 imports end within 0.1 seconds. Before, 28 of them did not end. Of the others 166 give the same mesh size or error as before.
  The remaining one, `Gn096.stp` at 1E307 with an absolute deflection in millimeters, now gives the same mesh as at 1E308 instead of the error.
- The bundle was checked in Chrome 156. A damaged model built in memory ends with every parameter set, and the 48 STEP scenes match their stored digests.
- The [new tests](../../test/src/mesh/bspline-walk-termination.test.mjs) limit the number of steps, so a walk without end fails instead of blocking the suite. Breaking any one of the three rules makes at least one of them fail.

## Not covered

A curve can also be too large for the chosen deflection without being damaged. A round hole with a radius of 1E15 mm and a deflection of 0.5 mm needs more than 100 million points.
Each step is above the parameter tolerance there, so the walk advances and no rule applies. Meshing becomes slow long before that size.
With the same deflection a hole with a radius of 1 km already gives 4,413 vertices in about 3 seconds, and one of 100 km takes more than 9 seconds. This is the same as before.
