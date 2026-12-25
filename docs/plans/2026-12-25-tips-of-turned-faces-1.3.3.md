# Tips of turned faces in 1.3.3

A turned profile can meet its axis, as the line of a cone does at the apex. Around such a tip, versions 1.3.1 and 1.3.2 could create too many
triangles and give an edge points that the neighboring face does not have. This was found in a STEP model with 585 bodies. Nothing was visible
there, but its cone-shaped chamfers were no longer closed. Generated bodies then showed more faults at tips and on turned or extruded arcs.
Many of them are older, and some were plainly visible. With 1.3.3, all of these bodies are closed and have the right size.

## Cause

At a tip, all angles around the axis are the same point, and the surface beside it faces every direction. Four steps did not consider this.

| Step | Behavior before |
| --- | --- |
| The refinement compares the normals at both ends of each link. | In the tip of a turned line or circle, it used an arbitrary normal and divided the links there again and again. |
| The projection looks for the angle and the profile parameter of a point. | It gave up when the turned line starts on the axis. |
| An edge starts at the angle at which the edge before it ended. | In a tip, this angle says nothing about the next edge. Its parameter curve ran diagonally, so that it received points that the neighboring face did not have. |
| The refinement compares the middle of each link and triangle with the surface. | The angle that a node in the tip stores has no meaning, so the middle lay in a wrong place. The WASM importer adds triangles for the same reason. |

A spline ends at its tip, which the importer already considered. A line has no end there, and a circle goes on behind the axis. Up to 1.3.0,
the importer turned most of these lines into cones, some of them with the wrong side outside. Version 1.3.1 corrected the side and kept the
lines as turned profiles, so these steps now also had to deal with their tips.

## Rules

1. **Tips.** [`RevolutionTips`](../../src/brep/surfaces/analytic/adaptors/revolution-parameters.mjs) finds the points in which a turned line or
   circle meets the axis. The wire receives a collapsed edge there, as at the pole of a sphere.
2. **Angles.** An edge that runs into a tip [keeps its angle](../../src/mesh/sampler/bspline/projected-pcurves/revolution-interpolation.mjs) up to
   there. Links and triangles [take their angle from their other nodes](../../src/mesh/sampler/bspline/refinement/candidate-collection.mjs).
3. **Normals.** A tip has no normal, so there is nothing to compare.
4. **Tolerance.** A file can place a tip slightly beside the axis. The tolerance of the vertex then decides whether the edge ends in the tip. It also
   decides whether an edge on a sphere [ends in the pole](../../src/brep/topology/wires/singular-wire-transfer.mjs).
5. **Whole circles.** A circle or ellipse that turns around one of its diameters passes every place twice, once with each side of the surface. The
   importer limits it to the half that the face means. A [trim](../../src/brep/surfaces/analytic/descriptors/trims-and-offsets.mjs) states this
   half. Otherwise, [the wires show it](../../src/brep/topology/wires/wire-vertices.mjs), because they have the face on their left. If they fit both
   halves, an edge along the turned curve shows the half. A face without a border covers the whole surface, and it looks outwards like every closed
   shell. Without any hint, the half with the outer normal counts, or the one around the start of the curve when this start is the widest point.
6. **Parts of a circle.** An arc or a part of an ellipse has two ends and no period. A projection
   [stays between these ends](../../src/brep/surfaces/analytic/vector-utils.mjs).
7. **Parts of a surface.** A wire through two tips divides the surface into two parts, and
   [its direction tells](../../src/mesh/sampler/general/trimmed-regions.mjs) which of them is the face. A wire that only runs along a seam and back
   limits nothing.
8. **Flat triangles.** The [general mesher](../../src/mesh/sampler/general/face-mesher.mjs) does not divide a triangle whose nodes lie on one line of the
   parameter plane. Before, it could divide the sides of such a triangle until it reached its limit of a million points. A generated body with a
   waist had two million triangles for this reason and now has between 92 and 1,070.

## Results

The tests write whole bodies and compare them with the exact values. A body counts as wrong when it has an open side, when a part of it is
folded or when its area or volume is off by more than 2% to 4%, depending on the test. The table shows the number of wrong bodies.

| Bodies | Number | 1.3.0 | 1.3.2 | 1.3.3 | WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Tips](../../test/src/mesh/turned-tips.test.mjs), the file contains any part of a turn | 180 | 107 | 68 | 0 | 65 |
| Tips, the curves run in any direction | 154 | 144 | 72 | 0 | 67 |
| Tips, the edges are copies of whole turned curves | 272 | 250 | 177 | 0 | 114 |
| Tips, in inches, millimeters and meters | 51 | 45 | 23 | 0 | 6 |
| Tips on the axis or slightly beside it | 306 | not finished | 130 | 0 | 67 |
| Cones, from coarse to fine | 135 | 121 | 63 | 0 | 87 |
| [Bowls between two turned circles](../../test/src/mesh/turned-diameters.test.mjs) | 128 | 96 | 96 | 0 | 96 |
| Balls, eggs and pills with a single face | 288 | 265 | 287 | 0 | 192 |
| Cavities in the shape of these bodies | 60 | 55 | 60 | 0 | 20 |
| [Notches between two tips](../../test/src/mesh/notched-turned-bodies.test.mjs) | 171 | 126 | 119 | 0 | 105 |
| [Turned bodies with an oblique end](../../test/src/mesh/oblique-turned-cuts.test.mjs) | 204 | 53 | 7 | 0 | 12 |
| [Columns with arcs](../../test/src/mesh/extruded-arcs.test.mjs) | 252 | 16 | 24 | 0 | 0 |

One body with a tip beside the axis took 194 seconds with 1.3.2. Version 1.3.0 was stopped there after nine minutes, with 163 of the first 256
bodies wrong. Version 1.3.3 needs at most a quarter of a second for any body of this table.

A ball, egg or pill with a single face states a whole circle or ellipse. Version 1.3.2 left such a body out when its file contains a seam, and
drew it with both sides at once otherwise. The WASM importer turns half of the balls and eggs inside out.

The chamfers in the model with 585 bodies need 10 triangles now. Its number of triangles is the same in all units again:

| Unit | 1.3.0 | 1.3.2 | 1.3.3 | WASM |
| --- | ---: | ---: | ---: | ---: |
| Inches | 14,052 | 15,093 | 14,148 | 16,420 |
| Millimeters | 14,052 | 20,964 | 14,148 | 16,420 |

In millimeters, 1.3.2 left 512 more sides of triangles without a partner than 1.3.0. Now only the outlines of its 567 loose faces are open, as
the file intends.

## Checks

- The library of KiCad 10.0.1 contains 7,237 STEP models with 11,440 bodies. 11,427 of them are identical to 1.3.2, and two differ only in the last
  digits. Nine others have the same shape, and three cases of crystals among them need 3,680 triangles instead of 5,888. The last two are inductors
  with [tubes without a seam](2026-12-25-tubes-without-a-seam-1.3.3.md), which 1.3.3 corrects as well.
- The 533 models with turned faces, nearly all of them from this library, take as long as before. 1.3.3 needed 125.5 seconds for them and 1.3.2,
  running at the same time, 125.3 seconds.
- All 144 [stored digests](../../tools/perf/reference-digests.json) match.
- `npm test` passes all 7,599 tests. The tests that need no reference build also pass with Node.js 20.17 and 24.22.
- 110 generated and real models give the same positions, normals and triangles in Chrome 156 as in Node.js, both on the page and in the
  [import worker](../../src/browser/import-worker.mjs).

## Not covered

- A line that lies skew to the axis forms a waist. If a flat face ends at a straight edge of this waist, only one of the two faces may have points
  between the ends of the edge. All of them lie on the same straight line, so nothing is visible, but the edge is not closed.
- A face on a whole turned circle or ellipse can have a single wire and neither a seam nor a point. Such a file leaves two possibilities. A circle
  around the axis can bound a cap that bulges outwards or inwards, and the importer takes the half that the last sentence of rule 5 names. A hole
  can bound the part inside of it or everything else, and the importer assumes the part inside. Programs that save whole curves write a seam into
  every face that runs all the way around, so this did not occur in any of the examined files.
- A whole circle or ellipse can miss the axis by more than 0.0000001 mm although it should lie on it. Its faces can stay open then. The 1,238
  turned circles and ellipses in the examined files lie exactly on the axis or at least 3.4% of their size beside it.
- A turned parabola or hyperbola has no limits of its own, and most faces on it are incomplete. No examined file contains one.
- Slender bodies such as needles are closed, but can have several times as many triangles as with WASM.
- `DEGENERATE_TOROIDAL_SURFACE` is still not supported. No model of the KiCad library contains it.
