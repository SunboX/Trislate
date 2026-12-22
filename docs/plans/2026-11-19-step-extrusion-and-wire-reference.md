# STEP extrusion depth and standalone curves in the Autodesk comparison

The public AP203 `socks.stp` example has a faceted solid and a second representation containing eight B-spline sheets, a trimmed extrusion, and a closed composite curve. All seven supplied screenshots show this model in Autodesk Viewer. Archived input `socks.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/socks.stp`)

## Geometry

The spline in entity `#8200` is swept along vector `#8199`. Its magnitude is one in the file’s inch units. The V interval in the rectangular trim `#8270` runs from 0 to 0.6, so the opposite edge is 0.6 inches (15.24 mm) along that vector. The bottom and tilted captures reveal the resulting projections on the other side of the sheets. For a STEP surface of linear extrusion, the displacement is the V parameter multiplied by the extrusion vector. [ISO 10303-42, surface_of_linear_extrusion](https://www.steptools.com/stds/smrl/data/resource_docs/geometric_and_topological_representation/sys/4_schema.htm#geometry_schema.surface_of_linear_extrusion)

The comparison build converts the extrusion axis to a unit direction. Its rectangular-trim conversion leaves the V limits of this surface type in working coordinates, which yields a 0.6 mm sweep in a millimeter import. SRC applies the extrusion vector magnitude and the owning representation’s units on every STEP read. Direct callers, the ordinary SRC card, the warm-import benchmark and the reference panel all receive the 15.24 mm sweep at the default output unit. The regressions use equivalent working-space trims to verify its dimensions in several output units. [Extrusion dimension tests](../../test/src/api/rectangular-extrusion-dimensions.test.mjs)

For a periodic swept profile, the importer places the rectangular U limits in the basis interval and applies the declared trim sense. During healing it can translate all four natural pcurves to another period. The bounding box and the mesher consume those translated pcurves. The physical rim samples retain their original 3D curve parameters. The regression covers circles and ellipses spanning the seam in both trim directions. [Public regression](../../test/src/compat/periodic-extrusion-trim-reference-parity.test.mjs)

A rectangular U reversal reverses the swept curve while keeping the declared extrusion axis and its physical scale. Lines negate their direction and parameters. Conics rebuild their local axes. B-splines reverse their poles, rational weights, knot intervals and multiplicities, and a periodic spline rotates its poles at the active knot. The tests compare an inch import with the comparison build on the original synthetic STEP bytes. A second import checks the authored millimeter sweep and compares the full mesh against its equivalent working-coordinate geometry. [Public and worker verification](../../test/src/compat/reversed-extrusion-profile-reference-parity.test.mjs)

The assembly mesh exporter traverses faces. On this file that omits a separately authored curve of five trimmed lines and three B-splines. The visual reader requests `includeWires` and renders these finite segments with depth testing. At the default tolerance the eight strokes produce 61 line segments. The largest gap between adjoining endpoints is below 0.00000003 mm. [Standalone curve tests](../../test/src/mesh/standalone-curve-sampler.test.mjs)

In the tilted view the wavy stroke near the top of the light sheet is part of that explicit curve. The rounded return at the foot of the sheet follows a crease in the faceted solid. At its center the edge between points `#244` and `#245` joins faces `#1963` and `#3283` at 89.84°. The projected crease lies a median 0.37 pixels from the dark stroke over 115 columns of the reference image. [Tilted view at capture resolution](evidence/2026-11-19-socks-tilted-detail.png)

## Fixed views

The comparison uses the same view selector and frame as `filler.stp`. The live `src` geometry appears on the left. The corresponding Autodesk PNG appears on the right and links to the full original. Both use the 2708 × 1529 capture coordinates and the same crop of the viewer header and footer. The seven camera fits use the projected mesh outline and visible landmarks, including the gap between the flanges in the tilted view.

The fixed scene uses measured diffuse illumination, studio reflections and ambient occlusion. The distance between each occluder and the support plane controls its contribution to the ground shadow. In views with authored wires, the camera depth range encloses the faces, wires and shadow plane. A slope-scaled depth offset on the filled faces preserves both the visible wire and the crease where the sheet lies against the solid. The interactive cards use their own materials and lights. The cameras and lighting were recovered from the images.

## Browser measurements

All seven selections rendered in Chromium at 2708 × 1529. Median distances from the projected mesh outline to the corresponding image edge ranged from 0.40 to 0.63 pixels. The table gives the absolute difference in displayed sRGB levels on a scale of 0–255. It averages the three channel errors at each pixel inside the projected face mask, with one boundary pixel removed. The tilted and bottom views retain the largest differences around highlights and contact edges. [Tilted comparison screenshot](evidence/2026-11-19-socks-reference-comparison.png)

| View | Face pixels compared | Mean RGB error | 90th percentile |
| --- | ---: | ---: | ---: |
| Front | 398,725 | 3.18 | 7.00 |
| Right | 561,605 | 1.03 | 3.00 |
| Left | 588,963 | 0.88 | 1.00 |
| Back | 444,726 | 2.82 | 8.00 |
| Top | 147,840 | 2.87 | 6.00 |
| Bottom | 132,974 | 4.09 | 10.33 |
| Slightly Tilted | 165,806 | 5.22 | 14.33 |

Chromium and WebKit both displayed all seven angles. In Chromium, the pixels inside each original interactive card matched before and after enabling the fixed comparison and switching through its cameras. Over 16,000 aligned, uniformly shaded interior pixels on each card also matched the saved pre-change screenshot exactly. A fresh import and an IndexedDB cache hit produced identical pixels for the tilted view.
