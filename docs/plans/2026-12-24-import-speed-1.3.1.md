# Import speed and complete faces in 1.3.1

Version 1.3.1 reads the 7,237 STEP models of the KiCad library with 8% fewer processor cycles than 1.3.0. It needs 26% of the cycles of the
WASM importer. Parts with many holes, long outlines, many faces or many bodies gain most: the largest ones used to take minutes or failed.
Faces around closed surfaces, which used to be missing, filled or folded in some cases, are now complete, and drilled parts are closed in
every notation that was tested. The intact models of the lab keep their shape.

## The KiCad library

The library of KiCad 10.0.1 contains 7,237 STEP models of electronic components, which are not part of this repository. Fourteen Node.js 22
processes per importer shared the files, and each process read its part one file after the other. The table adds up the cycles of the main
thread in billions.

| Size of the file | Files | 1.3.0 | 1.3.1 | WASM | Files no slower than WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| Up to 100 KB | 2,384 | 280 | 247 | 393 | 2,222 |
| 100 to 200 KB | 986 | 249 | 221 | 481 | 934 |
| 200 to 500 KB | 1,654 | 671 | 574 | 1,737 | 1,593 |
| 500 to 1,000 KB | 1,250 | 633 | 617 | 2,694 | 1,246 |
| More than 1,000 KB | 963 | 992 | 951 | 4,557 | 963 |
| **All** | **7,237** | **2,826** | **2,609** | **9,861** | **6,958** |

Trislate needs no more cycles than WASM for 6,958 of the 7,237 files. With 1.3.0 it was 6,755.

## Parts with many holes, edges or faces

The library and the gallery hardly contain large faces, so these parts are generated. Each one was imported once in a new process. The table
shows the seconds of the import without the start of Node.js. An import was stopped after 60 seconds.

| Part | 1.3.0 | 1.3.1 | WASM |
| --- | ---: | ---: | ---: |
| Cylinder face with 1,600 holes | 50.1 | 1.65 | 24.1 |
| Plate with 1,600 round holes | 3.43 | 3.01 | 28.0 |
| Tube with 400 square holes and their walls | 33.9 | 1.51 | 4.37 |
| Sphere face with 400 holes | fails | 0.52 | 1.94 |
| Torus face with 400 holes | 3.48 | 0.48 | 2.18 |
| Dome with 233 staggered holes | no triangles | 0.68 | 3.24 |
| Torus band with 233 staggered holes | no triangles | 0.80 | 7.44 |
| Extruded face with 64 holes of six spline edges | 11.7 | 0.51 | 0.75 |
| Flat comb with 32,000 edges | 39.5 | 3.17 | more than 60 s |
| Torus face with a hole of 3,000 edges | 28.2 | 1.31 | 13.2 |
| Extruded face with a hole of 3,000 edges | more than 60 s | 1.29 | 16.7 |
| Wire of a long coil | 1.60 | 1.66 | 2.78 |
| Shell with 40,000 faces | 5.85 | 5.48 | 26.9 |
| Shell with 140,000 faces | fails | 20.7 | more than 60 s |
| 1,600 parts with a drilled cylinder face | fails | 2.75 | 3.69 |
| Assembly with 16,000 instances of a part | 0.91 | 0.89 | more than 60 s |
| 4,000 boxes made of spline faces | 27.4 | 21.9 | 22.6 |
| Ring of a spline surface with a slot around it | more than 60 s | 0.36 | no triangles |

"No triangles" means that the importer returns no error and leaves the perforated face out. "Fails" means that it ends with an error or
needs more memory than the process has.

Large files in the other formats, and faceted or tessellated STEP files, were measured in the same way:

| File | 1.3.0 | 1.3.1 | WASM |
| --- | ---: | ---: | ---: |
| IGES, 1,000 boxes of planes | 1.13 | 1.16 | 5.49 |
| IGES, 4,000 boxes of planes | 3.46 | 3.48 | 31.1 |
| IGES, 1,000 boxes of spline faces | 5.84 | 5.67 | 6.47 |
| STEP, faceted model of 19,320 triangles | 1.94 | 1.92 | 8.49 |
| STEP, the same with edges | 2.53 | 2.43 | 12.4 |
| STEP, tessellated model of 1,957,200 triangles | 0.81 | 0.74 | 8.17 |
| BREP, 1,000 boxes | 1.13 | 1.14 | 0.97 |
| BREP, 8,000 boxes | 6.91 | 6.75 | fails |
| VRML, mesh of 980,000 triangles | 0.16 | 0.16 | not supported |

## Faces that were incomplete

Version 1.3.0 did not change any mesh, so the surveys in this section compare with 1.2.2.

A generated face has a known area and a known border. The survey below imports the usual combinations of wires on cylinders, cones, spheres,
tori, extrusions, revolutions and spline surfaces. A face counts as wrong when its area differs by more than 2%, its border by more than 5%,
or when more than 0.5% of it is folded.

| Wires of the face | Faces | 1.2.2 | 1.3.1 | WASM |
| --- | ---: | ---: | ---: | ---: |
| Exact wires | 3,872 | 52 (0) | 0 | 304 (208) |
| Vertices beside the ends of their edges | 2,420 | 86 (9) | 0 | 331 (198) |
| Points rounded to two to five decimals | 1,936 | 51 (9) | 0 | 225 (149) |
| Outlines with a wrongly stated direction | 288 | 36 (30) | 0 | 9 (6) |
| Slots around the axis | 96 | 38 (5) | 0 | 40 (26) |
| Staggered holes | 220 | 200 (139) | 0 | 70 (40) |
| Balls with round holes | 96 | 0 | 0 | 28 (8) |
| Dimpled balls | 32 | 26 (0) | 0 | 12 (0) |
| **All** | **8,960** | **489 (192)** | **0** | **1,019 (635)** |

The table shows the number of wrong faces, and in brackets how many of them have no triangles at all. Some of these faces also took very
long. 1.2.2 worked for 23 minutes on a ring made of a spline surface with a slot that winds 1.4 times around its axis, and only a third of
the surface was right. 1.3.1 needs 0.36 seconds.

Some constructions of the STEP format are rare, but the format allows them. The next survey writes them on all kinds of surfaces. Here a
face also counts as wrong when it looks to the other side.

| Kind of face | Faces | 1.2.2 | 1.3.1 | WASM |
| --- | ---: | ---: | ---: | ---: |
| Flat faces with an edge that is walked out and back | 600 | 255 | 0 | 0 |
| Curved faces with such an edge | 6,992 | 1,411 | 0 | 988 |
| Tubes with vertices just before or behind the start of their circles | 864 | 36 | 0 | 0 |
| Lines that turn around an axis | 1,056 | 344 | 32 | 96 |
| Lines that move along a path | 4,592 | 3,426 | 0 | 132 |
| Faces with edges on a trimmed surface | 3,652 | 1,352 | 0 | 774 |
| Trimmed surfaces without edges | 288 | 234 | 0 | 0 |
| Faces whose outline or holes touch at a vertex | 4,488 | 244 | 0 | 0 |
| Faces with a slit and a strip at the same vertex | 192 | 144 | 0 | 0 |
| Faces with steps or teeth along a border | 13,056 | 1,358 | 0 | 1,486 |

In the 32 remaining faces, the line crosses the axis. Such a surface covers every place twice, once with each of its sides. 1.3.1 shows the
same side as the WASM importer.

Faces that share a border need the same points on it. Otherwise a gap remains, often only as wide as a hair, and the background shines
through. The third survey writes two faces with a common ring, or a closed body, and measures the length of the open sides. A pair also
counts as wrong when a face is missing, folded, inside out or has the wrong area.

| Common ring | Pairs | 1.2.2 | 1.3.1 | WASM |
| --- | ---: | ---: | ---: | ---: |
| Circles between two different surfaces | 800 | 238 | 0 | 50 |
| Circles around a cap at a pole or a tip | 600 | 100 | 0 | 58 |
| Circles between faces of one surface, also around a hole | 692 | 132 | 0 | 142 |
| Splines between two bands of one surface | 768 | 64 | 0 | 59 |
| Splines between a surface and a wall | 4,608 | 1,078 | 0 | 292 |
| One periodic spline that starts at another place than the ring | 9,216 | 2,228 | 4 | 710 |

In the four remaining pairs, a triangle with a width of 0.000003 mm is missing. The KiCad library has such gaps as well: 39 models with
1.2.2, 47 with WASM, and 25 with 1.3.1. In 11 of these 25, the parts themselves do not fit together, and WASM shows the same open sides. In
13 coils, the file bounds a flat cap twice by the same half circle. The last one, a fuse holder, has a gap with a width of 0.00001 mm.

The last survey writes whole solids and compares their area and volume with the exact values. The same solid can be written in many ways:
with whole circles or with arcs, with or without seams, on native, turned, extruded or spline surfaces, and with edges that start at
different angles.

| Solid | Solids | 1.2.2 | 1.3.1 | WASM |
| --- | ---: | ---: | ---: | ---: |
| Turned lines, whole circles | 2,880 | 2,728 | 0 | 0 |
| Turned lines, circles of two arcs | 2,880 | 2,736 | 0 | 0 |
| Straight, round and free profiles, whole circles | 4,536 | 1,496 | 0 | 110 |
| Straight, round and free profiles, circles of two arcs | 4,536 | 2,019 | 0 | 198 |
| Columns on extruded profiles with level, oblique or wavy ends | 3,840 | 818 | 0 | 456 |
| Such columns on closed spline surfaces | 3,072 | 128 of 768 | 0 | 0 |
| Plates with ball-shaped hole bottoms and domes | 2,688 | 452 | 0 | 34 |
| Plates with random holes, bosses and slots | 2,400 | 1,904 | 0 | 0 |
| Blocks in which the seams of a wall and a ball meet at one point | 1,944 | 1,086 | 0 | 0 |
| Blocks with random holes, balls and arcs | 1,600 | 1,101 | 0 | 35 |
| Balls whose border runs close to a pole | 6,000 | 3,398 | 0 | 191 |

With 1.2.2, only every fourth column on a spline surface was checked.

These were the causes:

- **Holes that leave no straight cut.** A surface that closes on itself needs a cut before it becomes flat. The mesher looked for a straight
  line between the holes. Staggered holes, like those of a golf ball or a colander, leave none free, and the face was left out. The [cut now
  leads from hole to hole](../../src/mesh/sampler/general/hole-route.mjs).
- **Slots around the axis.** A slot that winds around a sphere, a torus or a turned part more than once is wider than the surface in its
  parameters. It was taken for the outline of the face.
- **Outlines with the wrong direction.** Some files state the direction of an outline the wrong way round. When the outline contains a seam,
  it cannot be a hole, and the importer now recognizes it.
- **Vertices beside the ends of their edges.** The curves of a file end near a vertex, not exactly on it. The mesher joins them with a short
  connection, which can run backwards. It then took the outline for a hole and refined nothing inside, or the outline crossed itself and the
  face stayed empty.
- **Circles between two spheres.** Two faces that share a circle divided it differently when one of them had more holes. On a ball with a
  diameter of 60 mm the gap was up to 0.03 mm wide.
- **Edges on a part of their supplied curve.** A supplied parameter curve can be longer than its edge. Three KiCad models (DIP-32, SOT-553
  and SOT-563) had faces that were stretched to the end of the curve.
- **Closed profiles of extruded and revolved surfaces.** An edge that crosses the start of a spline profile was projected to the wrong side.
  The face lost a part of its area or became much coarser than the rest of the part. Most files say that such a profile is closed, but some
  only repeat its first point at the end. Both now count as [closed](../../src/brep/surfaces/bspline/curves/step-curves.mjs).
- **Walls around a closed profile.** The upper and the lower edge of a wall can start at different places. The mesher of these walls joined
  them with one straight seam, which added up to 22% to the area.
- **Cuts beside a hole.** The triangles beside a cut followed the surface more closely than the cut itself, and some of them were folded.
  Very fine meshes of the wire in a coil had the same defect.
- **Circles that a seam divides.** The two circles of a spline tube can start at different angles. The seam between them then divides one
  circle. The [check for crossing edges](../../src/mesh/sampler/planar/edge-amplification.mjs) kept the first part for the whole circle,
  found crossings that do not exist and replaced the circle by that part. The tube vanished when a vertex lay only 0.000001 mm before the
  start of its circle.
- **Edges that a wire walks out and back.** An outline can lead to a hole and back along the same edge, or walk an edge into the face or
  beside it. Rounding decided which of the two walks came first, and the triangles between them were lost. The importer now [removes such an
  edge](../../src/brep/topology/wires/wire-vertices.mjs) when it bounds nothing. When it leads to a hole, the edge stays in the mesh as a
  [slit](../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs) with material on both sides.
- **Outlines that touch themselves at a vertex.** Two parts of a face can meet at a single point. No triangle reaches across such a point,
  so the mesher left a part out or covered another one twice. It now [divides the parts one by
  one](../../src/mesh/sampler/general/polygon-triangulation.mjs). When a slit began at such a point, the [walk along the
  wire](../../src/brep/planar/wires/wire-explorer.mjs) ended after two edges, and a flat face lost up to three quarters of its area.
- **Borders with steps.** Several errors affected them. The [healing of a
  wire](../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs) joined its last curve with the first one, although a wire
  around a closed spline surface ends one period further, and the band had no triangles. The [check for crossing
  edges](../../src/mesh/sampler/wires/mesh-repair-snapshot.mjs) joined the same two ends, saw a line across all teeth, and refined the edges
  in five steps. Such a band had up to three times as many triangles as it needs. A band on a cylinder vanished when the file [stores the
  first vertex twice](../../src/brep/cylinders/wire-composition.mjs). A [cone with a stepped
  rim](../../src/mesh/sampler/ruled-surfaces/boundaries/patches/face-base.mjs) had a single node at its tip, whose normal fits only one
  side, and half of its triangles were turned around.
- **Holes beside the tip of a cone.** The parameters of a surface are distorted around a pole, where a whole line of them is one point.
  Beside a drill tip with a hole, a few small triangles were folded. The [general mesher](../../src/mesh/sampler/general/face-mesher.mjs)
  now replaces the long side of such a triangle.
- **Slots with many turns.** The strip between two turns is much longer than wide. The triangles reached over several turns, and the face
  got up to 40% too much area. The [triangulation](../../src/mesh/sampler/general/polygon-triangulation.mjs) now cuts off the corners with
  the best shape first. The WASM importer shows no triangles for a sphere or a torus with 20 or 60 such turns.
- **Rings that a seam divides.** The seam of a closed surface divides a ring on its border, and every face along the ring needs a point
  there. Each face looked for the seams of some of its neighbors only, or placed the point a rounding error beside it. All faces now share
  [one list of cuts](../../src/mesh/sampler/periodic/seam-cuts.mjs) and the points of the undivided edge.
- **Rings on one periodic spline.** All edges of a ring can lie on a single closed spline that starts at another place than the ring. Parts
  of such an edge were taken from the [wrong turn](../../src/mesh/sampler/periodic/seam-edge-sampling.mjs) of the curve or of the surface,
  and the mesh had gaps or no end.
- **Faces beside a pierced ball.** A closed spline surface with holes has no outer wire. The importer compared the wires with the [natural
  border](../../src/mesh/sampler/geometry/bounds/natural-bound-intervals.mjs) of the wrong surface to find the side of the face, and its
  neighbor was drawn inside out.
- **Lines that turn around an axis.** A line at a right angle to the axis forms a disk, but it was described as a cone without height. A
  line that runs against the axis forms a cylinder or a cone that looks the other way.
- **Circles that consist of arcs.** Many programs write a circle as two arcs. The seam of a cylinder can divide one of them into parts whose
  angles lie a full turn apart. A flat face [sorted all points by angle](../../src/mesh/sampler/planar/loops/analytic-wire.mjs) and misread
  the direction of its wires, so a ring stayed empty and its hole was filled. A rounding beside the cylinder got the [points of the
  undivided arc](../../src/mesh/sampler/sampling/overrides/point.mjs), which left a gap.
- **Rings of a drilled hole.** The seams of a wall and of a ball, and the poles of the ball, can all divide the same arc of a ring. Each
  face looked for these places on its own. Some missed the cut of a neighbor, others placed it a rounding error beside the common vertex or
  a full turn away, and the wall or the bottom of the hole had gaps. The first face on an arc now [creates the
  vertex](../../src/mesh/sampler/periodic/seam-edge-sampling.mjs), and all others keep it together with its parameter. Each part of the arc
  is [refined for all of its faces](../../src/mesh/sampler/pcurves/owner-pcurves.mjs).
- **Ball-shaped bottoms and domes.** The border of a ball can run through a pole, or so close to it that it crosses the seam line several
  times. The mesher joined the wrong ends of such a border or took the wrong side of the pole for the face. The
  [border](../../src/mesh/sampler/sphere/patches/wire-pcurves.mjs) now stays in one piece, and its side of both poles is checked once more
  when it is joined.
- **Walls on extruded ellipses.** The two closed edges of a wall with a seam [lost their last
  point](../../src/mesh/sampler/extrusion/dense-strips.mjs). The strip beside the seam was refined again and again, and an oblique end
  stayed open. An oval LED of the KiCad library got twice as many triangles as necessary.
- **Oblique cuts through closed spline surfaces.** The seam of the surface divides the ellipse of the cut. The refinement took the points of
  [both parts](../../src/mesh/sampler/pcurves/owner-pcurves.mjs) for one range and added almost one more turn. A short tube got 200,000
  triangles, and most of them were folded.
- **Lines that move along a path.** Such a surface is a plane, and a face can lie anywhere on it. The search for the nearest point ended
  after one length of the line's vector, so faces further along the line were lost. The importer now describes the surface as a
  [plane](../../src/brep/surfaces/analytic/descriptors/trims-and-offsets.mjs). It keeps the line for its limits.
- **Trimmed surfaces.** A trim can reverse the direction of a parameter, and each reversed direction turns the surface around. Planes,
  revolved lines and spline surfaces ignored this. The trimmed part of a closed spline surface also counted as its whole period.
- **Surfaces without edges.** A trimmed surface in a geometric set, or with a single point as its only bound, covers its whole rectangle.
  Only some kinds of surfaces were filled. The [general mesher](../../src/mesh/sampler/general/face-mesher.mjs) now fills all of them.

Three errors ended an import:

- A list with more than about 100,000 entries exceeded the number of arguments that a function call can have. This affected shells with that
  many faces, outlines with very many points and very fine meshes ("Maximum call stack size exceeded").
- A face on a sphere with several hundred holes needed more memory than the process had.
- A supplied line without length made the import fail. The line follows the border of a spline surface, and its direction deviates by a
  rounding error. It is now refused, as it already was on cylinders and cones, and the edge is projected onto the surface.

## What changed in the calculation

### Faces with many holes

Every step that prepares a face looked at all of its wires again for each edge or for each pair of wires. The work grew with the square or
the cube of the number of holes. These results are now calculated once per face, or only for wires that come close to each other:

- the parameter curves, tolerances and boxes of all edges of a [cylinder](../../src/mesh/sampler/cylinder/boundary-pcurves.mjs), a
  [torus](../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs) or a
  [sphere](../../src/mesh/sampler/sphere/edge-amplification.mjs),
- the check for crossings between the faces around the [same cylinder or cone](../../src/mesh/sampler/planar/edge-amplification.mjs),
- the search for [wires that touch each other](../../src/brep/planar/healing/analytic-wire-intersection-healing.mjs) and for wires inside of
  others,
- the search for a [missing seam](../../src/mesh/sampler/periodic/missing-seam.mjs),
- the [corners that holes share](../../src/mesh/sampler/general/polygon-triangulation.mjs) when a region is divided into triangles.

### Long outlines

An outline with thousands of edges was searched from its start for each edge, and each edge was compared with all others. The [order of the
edges](../../src/mesh/sampler/pcurves/wire-order.mjs) and the [search for crossings](../../src/brep/planar/healing/intersection-repair.mjs)
now only look at edges beside each other.

### Borders with many teeth

A border with teeth has thousands of short edges. Several steps looked at all of them again for each edge: the healing of repeated wires on
[spheres](../../src/mesh/sampler/sphere/patches/wire-pcurves.mjs),
[tori](../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs) and [periodic
surfaces](../../src/mesh/sampler/periodic/wire-domain.mjs), the seam of a [closed
extrusion](../../src/mesh/sampler/extrusion/boundaries/periodic-analytic-bands.mjs), the [order of edges with a fixed
direction](../../src/mesh/sampler/pcurves/wire-order.mjs), the [face to which a projected edge
belongs](../../src/mesh/sampler/bspline/rails/rail-pcurves.mjs), and the [removal of
triangles](../../src/mesh/sampler/bspline/polygons/cavity-edge-workspace.mjs) when a node is inserted. These results are now kept for the
whole face or found through an index.

The seam between two such borders compared each node of one border with each node of the other. It now looks at the [closest
nodes](../../src/mesh/sampler/general/trimmed-regions.mjs) only. The [workspaces of point
projections](../../src/brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs) moved to the end of a `Map` with each read, by deleting
and adding their key. V8 leaves a deleted place behind in the chain of the key, so each read took longer than the one before. They are now
kept in a linked list. The wire of a sphere is [projected once](../../src/mesh/sampler/sphere/patches/boundaries/periodic-seams.mjs) for all
of its edges.

The table shows the seconds for a band whose borders have 400 teeth.

| Surface | 1.3.0 | 1.3.1 | WASM |
| --- | ---: | ---: | ---: |
| Cylinder | 6.00 | 0.97 | 12.2 |
| Cone | 19.9 | 1.35 | 11.5 |
| Sphere | fails | 1.25 | 12.8 |
| Torus | 15.5 | 0.75 | 12.8 |
| Turned circle | 2.82 | 0.84 | 12.7 |
| Turned spline | 11.4 | 3.23 | 13.7 |
| Extruded circle | 17.7 | 0.95 | 11.7 |
| Extruded spline | 13.5 | 8.20 | 17.1 |
| Sphere as a spline surface | 57.3 | 6.14 | 23.8 |
| Torus as a spline surface | 28.3 | 4.71 | 22.6 |

With 1,600 teeth on one of its borders, a band on a torus takes 2.13 seconds instead of 54.6, and WASM needs 129. On a sphere, 1.3.0 ran out
of memory, 1.3.1 takes 1.70 seconds, and WASM 130.

### Walls on extruded profiles

The mesher of extruded walls kept a [log of its refinement](../../src/mesh/sampler/extrusion/dense-strips.mjs) for diagnostics, also in
ordinary imports. It examined unchanged edges again in each pass, and the choice of the grid evaluated the same [points of the
profile](../../src/mesh/sampler/extrusion/boundaries/complex-polygon.mjs) for every row. The 3,840 columns of the survey above now take 171
seconds instead of 1,260, and WASM needs 228.

### Large shells and many bodies

The faces of a shell get a common direction by walking from face to face. The [walk](../../src/brep/topology/shells.mjs) took the next face
from the start of a growing list. It now follows a list of successors.

Two other steps looked at the whole model again for each of its bodies or faces. The box of a cylinder, a sphere or an extruded face needs
the neighbors of its edges, and the [table of all edges](../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs) is now shared by
all bodies. The [tolerances of spline edges](../../src/mesh/sampler/bspline/shared-wire-healing.mjs) are published body after body, and only
those that changed count.

### Refinement of curved faces

The general mesher divides triangles until they follow the surface. It kept them as small lists and found the neighbors of a side through a
text key. The [triangles](../../src/mesh/sampler/general/face-mesher.mjs) and the
[neighbors](../../src/mesh/sampler/general/polygon-triangulation.mjs) are now stored in flat lists of numbers, and only the sides that
change are entered again. The result is the same number by number, and the generated faces of the survey above take 23% less time.

### Closed surfaces

The size of the area that a face covers determines the grid of its first nodes. For a face around a whole surface with a single hole, this
area was taken from the hole, and the mesh became up to four times as fine as necessary. The
[range](../../src/mesh/sampler/geometry/bounds/natural-bound-intervals.mjs) now follows from the direction and the turns of the wires. A
mesher that cannot handle a face around a closed spline surface also notices it before it builds a mesh.

### Outlines of revolved faces

A face on a surface of revolution needs the shared polygons of its edges and a parameter curve for each edge. The mesher took both from the
[outline](../../src/mesh/sampler/ruled-surfaces/boundaries/analytic-wire-replay.mjs), projected every point of it onto the meridian and then
replaced the parameters by those of its own curves. Now it asks for the polygons only. The outline projects just the ends of the edges,
which determine their order.

### Boxes of revolved faces

The size of a shape sets the accuracy of its mesh. A curved face whose simple box lies inside the box of the other faces does not need an
exact one. This now includes [faces on a surface of revolution](../../src/mesh/bounds/working.mjs). They stay between the circles that the
control points of their meridian describe around the axis, and their exact box needs a projection of every edge onto the meridian. The
rounded edges of many electronic components are such faces.

### Size of faces with several outlines

The size of a ball band, or of a turned face with several outlines, came from its edges only, so the bulge between them did not count. Such
faces were meshed up to a quarter finer or half coarser than requested. All outlines are now projected and [united in the same
turn](../../src/mesh/sampler/geometry/bounds/natural-bound-intervals.mjs) of the surface, and the rings and holes tell how far the face
reaches. The size hardly matters for solids, whose other faces enclose these ones.

### Straight edges with a supplied parameter curve

A STEP file can supply a curve in the parameters of the surface for every edge of a face. The importer has to
[align](../../src/mesh/sampler/pcurves/stored/boundary.mjs) it with the parameters of the 3D edge. It did this again in each step that
needed the edge, from the search for crossings to the mesh. Now the result is kept until the edge, the surface or the precision changes. The
number of alignments in the lab files falls from 5,536 to 362.

### Projections onto extruded and revolved surfaces

The tolerances, the shared edges and the mesh of a face each projected its edges again. The
[projection](../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs) is now kept as long as its inputs stay the same. Only
inputs that matter for the surface count: the tolerance of a vertex, for example, changes a projection only where the [profile of a turned
face](../../src/mesh/sampler/bspline/projected-pcurves/revolution-interpolation.mjs) touches its axis. In a band on an extruded circle whose
holes are filled by other faces, each edge of a hole is projected 2.5 times on average instead of 20. Points outside of the box of the
rotated profile are no longer [searched along the seam](../../src/mesh/sampler/bspline/projected-pcurves/endpoints/line-check.mjs) of a
turned face.

### Cuts between the wires of a band

A band around an axis can have a hole, or wires that the special meshers do not know. The general mesher then [cuts it
open](../../src/mesh/sampler/general/trimmed-regions.mjs) between its wires. It tested each possible cut against each side of each wire. The
sides are now sorted along the wires, and a cut is only tested against those beside it. In a D-sub connector with 15 pins, the number of
tests falls from 611,041 to 8,143. Its import takes 953 million cycles instead of 1,697, and WASM needs 1,236.

## First imports of the lab models

Each model was imported once in new Node.js 24 processes. The table adds up the medians of three runs in millions of cycles.

| Folder | 1.3.0 | 1.3.1 |
| --- | ---: | ---: |
| Electronic components | 26,562 | 26,368 |
| STEP Tools, AP203 | 65,825 | 65,083 |
| Mambo, basic | 6,678 | 6,645 |
| Mambo, simple | 6,073 | 6,068 |
| Mambo, medium | 6,739 | 6,694 |
| NIST, geometry only | 14,702 | 14,791 |
| NIST, AP203 with PMI | 9,752 | 9,892 |
| NIST, AP242 with PMI | 22,842 | 22,653 |
| Generated scenes | 4,126 | 4,056 |
| **All** | **163,299** | **162,250** |

In Chrome, the comparison page of the lab imports every model with both engines at the same time. The 302 models that Chrome 159 compares
take 32.8 seconds with Trislate and 33.2 seconds with WASM. With 1.3.0 it was 32.9 seconds. The values are the sums of the medians of three
runs. As before, 275 models are equal to those of WASM. The [times of all models](evidence/2026-12-24-131-gallery-cards.csv) are next to
this report.

## Where WASM is still faster

The first import of a process is the slowest for JavaScript, because the engine has to compile and optimize each function first. The [1.2.2
measurements](2026-12-23-first-imports-1.2.2.md#where-wasm-is-still-faster) show the difference for small models, and it is about the same
in 1.3.1. Solids with several hundred small walls that are extruded from spline curves also remain slower on their first import: A face with
64 holes and the 388 walls around it takes up to 25% more cycles than with WASM, depending on the surface of the face. Only on a torus,
Trislate needs fewer.

Trislate overtakes WASM at a moderate size. 56 parts were built with FreeCAD: a cone, a cylinder, a sphere, a torus, and an extruded, a
turned and a spline body, each with round holes, slanted holes, teeth or windows. The first imports of the 28 parts with 24 such cuts take
16.1 seconds in total, and WASM needs 15.8. Those with 120 cuts take 40.5 seconds, and WASM needs 63.1.

Faces on extruded spline profiles whose edges are arcs take about 1.7 times as long as with WASM, because every arc is projected onto the
profile. None of the examined real files contains such a face. Curved faces with a slit or a cut take 1.3 to 1.7 times as long.

Profiles whose ends lie 0.00001 mm or more apart still count as open, and a face that crosses this gap is drawn wrongly, as before. The WASM
importer has the same limit at a hundredth of this distance. A wire can also cross itself at a vertex, so that one of its two parts runs the
wrong way round. Such a face gets a part of its area twice, where WASM shows both parts.

## Checks

- Of the 1,107 imports of intact test models, 1,102 give the same result as with 1.3.0, bit for bit. Two others contain the same triangles
  in another order. The last three use a very coarse setting, and their meshes are now equal to those of the WASM importer.
- Of the 7,770 imports of files that are damaged on purpose, 7,674 give the same result. The other 96 belong to 37 files. In 12 of them,
  only the order of the triangles, a normal or a triangle without area changes. The others contain one of the errors described above. No
  import ends with an error.
- 7,203 of the 7,237 KiCad models have the same mesh as with 1.3.0. The other 34 contain one of the constructions described above, and none
  of them has got worse.
- 406 models of the lab and of the KiCad library were exported again with FreeCAD, which supplies a parameter curve for every edge. They
  take 233.2 billion cycles instead of 258.8, and WASM needs 332.6. 33 of them differ from 1.3.0, because some of their edges cover only a
  part of the supplied curve. One more file opens for the first time.
- `npm test` passes all 7,441 tests, and the 144 [stored digests](../../tools/perf/reference-digests.json) match.
- 6,028 generated faces and bodies were compared with the WASM importer number by number. 1.2.2 had the same mesh for 1,224 of them, and
  1.3.1 has it for 1,318. None of the earlier ones is lost.
- The new tests compare the area, the border and the number of folded triangles of generated faces with the exact values. Other tests count
  the work of an import, so that it cannot grow with the square of the number of holes again.
- 131,832 generated solids are closed and have the right area and volume, among them 67,224 with drilled holes, bosses, slots, hole bottoms
  and domes. In 59 of 24,000 balls whose border runs close to a pole, a few triangles as thin as a hair are folded.
- 6,880 further faces with unusual spline surfaces have the right area and border: surfaces whose poles overlap although the file does not
  mark them as closed, surfaces whose knots do not end at the border, and edges on closed profiles.
- The demo pages and the examples open STEP, IGES, BREP and VRML models with the packed package in Chrome 159, without errors in the
  console.

## Experiments without a benefit

| Experiment | Result |
| --- | --- |
| Keeping the polygon of an edge for the neighboring face | Only 29 of 45,236 repeated samplings had the same settings |
| Keeping projections onto cylinders, tori, spheres and spline surfaces as well | Hardly any projection is requested twice |
| Creating fewer short-lived objects | Garbage collection takes about 10% of a first import, but no single step stands out |
