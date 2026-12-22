# Oriented STEP faces and matched reference views

## Geometry

In `filler.stp` the closed shell lists 19 faces. Eight entries refer to an
`ADVANCED_FACE` through a reversed `ORIENTED_FACE`. The original JavaScript
import and the shipped WASM both exported 11 faces in two disconnected meshes.
The comparison build expects each shell member to be a `FACE_SURFACE`.
The oriented wrapper has a different runtime type, so the reader skips that member.

The JavaScript STEP reader follows each oriented use of an `ADVANCED_FACE`
or `FACE_SURFACE` to its supporting face. A reversed use reverses the face
normal and the direction of each trimming bound. The outer loop and holes
keep their geometric domains, and shared source faces keep
their own orientation and styling. [STEP oriented face definition](https://www.steptools.com/stds/stp_aim/html/t_oriented_face.html)

Both interactive engine cards and their warmed timings use each public reader
on the original bytes. At default meshing settings SRC exports one solid
with 19 faces, 1,514 vertices and 2,172 triangles. All 3,258 geometric mesh edges have two
oppositely wound incident triangles. The regression constructs an equivalent model in memory
with explicit orientations for each face. The JavaScript import of the original
bytes matches that reference mesh in positions, normals, triangle order and
hierarchy in millimeters, inches and feet. Whole-model regression (`79b3499ecd01:test/src/compat/trimmed-bspline-domain-rendering-reference-parity.test.mjs`)

The file also relates the solid to a second representation containing a circle
of radius 2.54 mm at the STEP origin. Including this circle in the orbit
camera's bounding box moved the cap off center and made it appear smaller.
Optional line output identifies curves owned solely by such auxiliary
representations. The shaded comparison draws and fits the solid while
retaining directly assigned curves, mixed representations, and wire-only
products. Both orbit cards measure 9.525 × 3.505 × 10.210 mm and frame the cap
at a camera distance of 27.486 mm. The optional curve output preserves the circle.

## Visual comparison

The visual checks used seven Autodesk Viewer screenshots. Each
camera has a measured direction, up vector, projection and framing. The six principal views and the tilted view use perspective.
The calibration uses both the outer profile and visible interior boundaries.
The PNGs contain the rendered views and omit the original camera settings.

Each view places the `src` mesh on the left and the matching capture on the right. Both panes show the same crop of the 2,708 × 1,529 source
frame. The fixed preview imports the same surfaces as the ordinary SRC card
and uses its own material and lighting. The STEP file supplies no
material color for this part. Archived input `filler.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/filler.stp`)

In the full-resolution renders, 95% of the measured tilted rim and floor
landmarks fall within 1.3 pixels of their reference. Across the seven angles,
the mean absolute difference inside the model ranges from 0.43 to 2.21
grayscale levels out of 255. The contact shadow is generated from the mesh.

## Torque amplifier housing

The seven shells of `tork.stp` reference 310 faces directly and another 219
through reversed `ORIENTED_FACE` occurrences. The shipped WASM skips those
219 occurrences and splits the remaining 310 faces into 88 meshes. The
Public JavaScript reader follows every face use and returns 529 faces and 23,768
triangles across the seven solids. The complete result, including
positions, normals, indices and assembly hierarchy, matches the comparison build’s output
for the equivalent explicit face orientations. Full-model regression (`79b3499ecd01:test/src/compat/steptools-ap203-topology-parity.test/spline-and-revolution.mjs`)

The housing uses the same two-pane comparison as the filler. All seven captures
fit one perspective camera orbit. Its vertical field of view is 24.57° and its
distance to the pivot is 679.28 mm. Flange corners at different depths provide
Independent checks on the direction, roll and framing in the original
2,708 × 1,529 pixels.

The STEP solids have no authored colors. Their fixed views use calibrated studio
lighting, grazing reflections, ambient occlusion and a projected ground shadow.
The ordinary SRC card, warm-import benchmark and fixed reference panel
all receive the complete housing. **View authored STEP geometry** opens a
separate orbit view that also requests standalone curves. The fixed cameras
show the shaded housing in the original captures. Archived input `tork.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/tork.stp`)

The tilted capture shows a roughly 51-level brightness increase across the
near flange, including flat surfaces facing different directions. That pattern
is consistent with Autodesk Viewer's mouse-hover highlight. The screenshot
does not record the pointer. The comparison recreates the effect by picking
the visible occurrence at a calibrated image point and brightening its final
display color. A studio reflection and grazing-angle contact shadow reproduce
the bright strip on the flange's end. [Autodesk Viewer mouse-hover behavior](https://aps.autodesk.com/blog/viewer-tip-disable-mouse-hover-highlight)

Across 2,017 interior pixels of that strip, the mean absolute error dropped
from 56.93 to 0.63 per RGB channel on a 0–255 scale. The whole flange
averaged 1.28, the tilted view 2.26, and all seven views together 2.02 across
3,762,031 interior pixels. The other six live frames stayed byte-identical.
Visible ground shadows averaged 2.22 across the five views that show them.
The right pane opens the original full-resolution PNG. Archived input `tork.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/tork.stp`)

## Piston shell and reference cameras

The piston shell has 38 direct face uses and 28 reversed face uses. The shipped
WASM emits the 38 direct faces in seven disconnected meshes. The JavaScript
reader transfers all 66 faces into one closed mesh with 7,490 vertices and
10,778 triangles. Every geometric triangle edge has two opposite uses after welding at 10⁻⁷ mm and
discarding collapsed triangles. At default meshing settings `ReadStepFile(bytes)`
matches the compiled reader on the equivalent explicit faces, including vertex normals
and triangle order. Piston geometry regression (`79b3499ecd01:test/src/compat/steptools-ap203-topology-parity.test/spline-and-revolution.mjs`)

The piston uses the same seven-angle comparison as the filler. Its cameras fit
the silhouette, ring profiles and bore in the original 2,708 × 1,529 captures.
The straight bevel on the upper rim determines the tilted view's azimuth,
which the cylindrical sides alone cannot resolve. The projected bevel differs
from the measured edge by 0.62 pixels RMS. Across the seven angles, silhouette
intersection over union is 99.49–99.85% in the regions clear of the ground
shadow. The bottom tang is symmetric under a half turn, so the bottom camera
uses the orientation opposite the top camera.

The STEP carries no material color. The fixed scene uses measured studio light,
grazing reflections and a contact shadow derived from the mesh. The optional
wire output also contains a separate 2.54 mm construction circle at the model
origin. The Autodesk captures show the shaded solid. Archived input `piston.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/piston.stp`)

Across 3,847,587 projected solid pixels in the seven full-resolution Chrome
renders, the mean absolute difference from the reference was 2.55 per RGB
channel on a 0–255 scale. The median was 1 and the 95th percentile was 10.
The largest visible differences were at rim highlights and in the soft shading
around the grooves. Visible ground shadow pixels averaged a brightness
difference of 3.18 out of 255. The model pixels in both original orbit views
were identical before and after switching through all seven angles.
