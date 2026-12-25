# Tubes without a seam in 1.3.3

A tube on a closed spline surface has a ring at each end. Many files do not contain a seam between these rings, and the importer adds it. When
spline faces also begin at one of the rings, up to version 1.3.2 the wall of the tube could be missing, or the faces around it stayed open. This
was found in the inductor `L_Wurth_WE-LQSH-2512` of the KiCad library. In inches and meters, its core lost the wall of the round opening. The winding
lies there, so nothing was visible, but 350 sides of triangles were open.

## Causes

**A whole turn counted as a gap.** On such a surface, the end and the start of a ring are the same point, but their parameters lie one whole turn
apart. The [repair of gaps between edges](../../src/mesh/sampler/pcurves/wire-healing.mjs) took this turn for a gap. It measures a gap by its
middle, and the middle of a turn is the far side of the tube. If the tube was thin enough, the repair enlarged the common vertex to more than the
diameter of the tube, or it added an edge as at the tip of a cone. Later steps then took the ring for a single point.

The repair accepts a gap of up to one unit of the result, which is 1 mm, 25.4 mm or 1 m. In inches and meters, it therefore also changed
tubes of normal size.

**Two orders for one arc.** An arc between two faces first gets the points that its own curve needs. Then the surfaces on both sides add theirs, one
after the other. A face on a spline surface [started with itself](../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs) instead
of following the common order. If both surfaces needed more points, the two faces ended up with different ones. This happened in files that state a
coarse accuracy, from about 0.4% of the size of the tube. An example is a ball of 1.2 mm in a file with an accuracy of 0.005 mm.

## Rules

1. Two ends that lie one whole turn apart on a closed spline surface have no gap. Only a seam can join them, and the next step adds it. At a pole,
   such as the tip of a cone, the whole turn is a single point. The wire does lack an edge there, and the repair still adds it.
2. Every face divides an arc in the [common order](../../src/mesh/sampler/pcurves/owner-pcurves.mjs). The separate step for spline surfaces is gone,
   because the common one already visits them.

## Results

The [test](../../test/src/mesh/closed-surface-rings.test.mjs) writes tubes with two to four spline patches around one end, in files with units of
0.02 mm to 1 m. It imports them in several units and compares the volume with the exact value. The table shows how many of these bodies are open
or have a wrong volume. The test contains 264 of the 9,792 bodies that were compared.

| Wall of the tube | Stated accuracy | Result in | Bodies | 1.3.2 | 1.3.3 | WASM |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Closed spline surface | Fine | Millimeters | 288 | 18 | 0 | 0 |
| Closed spline surface | Fine | Inches | 432 | 158 | 0 | 0 |
| Closed spline surface | Fine | Meters | 432 | 186 | 36 | 36 |
| Closed spline surface | 0.1% to 2% of the size | Millimeters and inches | 1,296 | 517 | 0 | 0 |
| Any other surface | Both | All three | 7,344 | 0 | 0 | 1,056 |

The inductor is closed now. Its core has 11,460 triangles in inches instead of 3,184. In a second inductor, `L_Wurth_WE-LQSH-2010`, three faces
have slightly other triangles, and two bodies of a third model differ in the last digits. The two rules change nothing else in the 7,237 STEP
models of the library. Its 1,006 models with spline surfaces take as long as before, 208.3 seconds instead of 208.8 with 1.3.2.

## Not covered

In meters, small parts can still lose faces, because the importer calculates in the unit of the result and with fixed tolerances. The 36 bodies in
the table are balls of about 1 mm. Of the 7,237 models, 65 have 168 fewer faces in meters than in inches. The largest one has 0.15 mm², and 159 of
them are also missing with the WASM importer. For small parts, import in millimeters and scale the scene.
