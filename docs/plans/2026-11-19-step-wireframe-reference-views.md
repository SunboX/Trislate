# STEP wireframe and reference views for st203-bapl

The camera picker opens on **Slightly Tilted** and offers nine angles. Each selection places the live `src` mesh on the left and the matching reference on the right. Seven angles use the original Autodesk Viewer captures. **Bracket side** and **Opening side** use the independently verified STEP views of the two sides of the backing plate. Archived input `st203-bapl.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/st203-bapl.stp`)

![The Bracket side camera selected, with the live mesh on the left and the verified STEP view on the right](evidence/2026-11-19-st203-bapl-bracket-picker.png)

## Geometry viewed from both sides

The cross-shaped mount and the diamond-shaped ribs are visible from opposite sides of the backing plate. The image below uses two orthographic cameras at the same scale and neutral lighting to show the relief. For this independent render, the comparison reader received the 15 ambiguous edges as exact B-spline segments, made by inserting knots at the original directed endpoints in memory. All 711 faces and the 36 separately evaluated STEP curves are included. Original STEP model (`79b3499ecd01:test/testfiles/steptools-ap203/st203-bapl.stp`)

![Neutral CAD rendering of the bracket side and the exposed rib lattice on the opposite side](evidence/2026-11-19-st203-bapl-source-geometry.png)

Both 1,408 × 1,104 silhouette masks match those from public `src` on the original file pixel for pixel. On the bracket side, all sampled interior depths agree within the default 0.1373 mm deflection. On the opening side, 99.96% agree within that distance. Archived input `st203-bapl.stp` (`79b3499ecd01:test/testfiles/steptools-ap203/st203-bapl.stp`)

The oriented triangles of the closed solid enclose 44,811.9 mm³ in `src` and 44,810.5 mm³ in the independent triangulation. This volume comparison includes the entire solid, including surfaces hidden from both cameras.

## Standalone geometry

The STEP product links a closed body, a surface model with 43 open shells, an edge-based wireframe model and a geometric set. The comparison reader transfers the wireframe edges, then its mesh exporter traverses faces. Edges belonging only to the wireframe have no triangles.

With `{ includeWires: true }`, `ReadStepFile` also follows explicit `EDGE_BASED_WIREFRAME_MODEL` and `CONNECTED_EDGE_SET` membership. Each edge uses its topological vertices to bound the supporting curve. In this model that recovers 25 straight edges and four edges on degree-one B-splines. The geometric set supplies seven more trimmed lines. All 36 pairs of endpoints agree with an independent extraction of the STEP coordinates. Depth testing lets the shaded surfaces hide the portions of the wire behind them. [Wireframe importer regression](../../test/src/api/standalone-wireframe.test.mjs)

## Camera registration

For the seven Autodesk comparisons, the plate corners and straight edges constrain orientation, framing and perspective. Both panels apply the same crop to the original 2,708 × 1,529 frame. Twelve independently measured wire corners in the left, right and bottom captures project within 0.84 pixels of their image positions at full capture resolution. [Autodesk comparison](evidence/2026-11-19-st203-bapl-reference-comparison.png)

The two verified STEP views use the original verification cameras. Each full 704 × 552 frame spans 221 mm horizontally. The registration test projects two backing-plate corners and a raised feature on each side into its reference image. These landmarks agree to within 0.1 pixel. Matching the edges in the central 320 × 264 pixels of each live browser render to its reference gave a displacement below 0.01 pixel on both sides. [Opening side comparison](evidence/2026-11-19-st203-bapl-opening-picker.png)

## Appearance

The baseline exporter computes normals from each face's triangles. On a narrow curved rim with long triangles, that produces nearly uniform shading across areas where the source surface turns sharply. The fixed view requests `includeSurfaceNormals` in its own STEP import and uses the surface directions evaluated at the mesh nodes. The original cards use their ordinary imports and triangle-based normals. Baseline normal export · [Surface normal regressions](../../test/src/mesh/optional-surface-normals.test.mjs)

This STEP file leaves material color to the viewer. The seven Autodesk comparisons use a graphite studio finish and a ground shadow. The interactive cards use their ordinary import materials.

**Bracket side** and **Opening side** reproduce the two light sources used in the independent STEP rendering. The renderer samples eight directions across the main light and five across the fill light, with fewer samples on GPUs that have lower shader limits. The distance between a raised feature and the surface below it determines the width of its shadow, so the bracket casts a soft shadow across the backing plate while the lip of the opening casts a narrow contact shadow. In both live views, the unshadowed backing plate matches the reference at gray level 183 out of 255.

Fine outlines use the projected depth and surface normals at twice the reference resolution. Separate strokes trace folds between STEP faces, exposed edges of open sheets and the authored wire curves. The fixed-view import requests `includeOpenShellFlags` to identify those sheet edges. The stroke widths and contrast come from the independent drawing, and hidden curves are depth-tested against the shaded faces.

| Measurement at 704 × 552 | Previous live view | Updated live view | Verified STEP view |
| --- | ---: | ---: | ---: |
| Bracket side, inner rim shadow width | 5.47 px | 12.49 px | 12.76 px |
| Opening side, pocket shadow width | 5.24 px | 2.53 px | 2.44 px |
| Bracket side, mean edge contrast | 28.0 | 47.2 | 47.1 |
| Opening side, mean edge contrast | 35.0 | 53.1 | 51.5 |

Shadow width is the median distance from 20% to 80% of the light transition along vertical profiles on the same flat STEP face. Edge contrast is the 3 × 3 local grayscale range, averaged over interior pixels whose range exceeds 23 levels in the reference. Both figures use the reference-resolution images. [Bracket side](evidence/2026-11-19-st203-bapl-bracket-picker.png) · [Opening side](evidence/2026-11-19-st203-bapl-opening-picker.png)

## Rim geometry and the center bracket

Fifteen STEP edges use clamped B-splines whose end poles meet within the file's 0.03 mm uncertainty. The comparison build can project a seam vertex onto either end of such a curve. When it chooses the opposite end and sorts the two parameters, the transferred arc starts or ends at a different physical vertex. Nineteen faces use these edges. In the raw WASM render, narrow rim surfaces spread across the panel and the closed body is exported as a shell.

`src` now picks the seam representative that preserves the STEP edge's start, end and direction. When the directed interval crosses the seam between two interior parameters, it follows the intervening spans. The resulting model contains the authored solid with 668 faces and the 43 additional surface faces. At the default settings, triangle centers on four affected rims come within 0.123 mm of their original spline surfaces. On the same four faces, the raw WASM mesh contains triangles whose centers are provably at least 28 to 52 mm off their surfaces. The regression checks the geometry against the source patches, then checks serialization order against the comparison build with the same trimmed edges expressed unambiguously in memory. Seam regressions (`79b3499ecd01:test/src/mesh/reference-closed-bspline-transfer-range.test.mjs`) · Surface and reference comparisons (`79b3499ecd01:test/src/compat/bspline-range-node-frontier-retry-reference-parity.test.mjs`)

A separate calculation traced the original four directed curves of each rim face in its spline surface's parameter space and integrated the bounded area. For example, face #3010 covers about 179.8 mm². The default `src` triangles cover 179.5 mm². The raw WASM triangles assigned to the same face cover 6,343.9 mm².

The Autodesk Bottom capture has a straight diagonal between two perimeter vertices 184.42 mm apart. The two STEP edges that connect those points bow 48.34 mm and 101.80 mm away from that line. The Tilted and Left captures also hide the bracket ribs about 5.7 mm in front of the backing plate. The plate has an explicit central opening, and the source contains no face across the opening at that depth. The live view therefore shows more of the bracket.

![Bottom comparison with the two source rim curves marked on the left and the straight diagonal in Autodesk marked on the right](evidence/2026-11-19-st203-bapl-rim.png)
