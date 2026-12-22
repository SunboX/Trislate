# Reference triangle normals and cylindrical boundaries

The importer now computes exported normals from the retained face triangulation, matching the reference wrapper's unconditional vertex normal calculation call. Analytic normals remain the orientation and vertex-compaction inputs. After compaction, double-precision triangle cross products accumulate in float storage, normalize through the reference float reciprocal multiplication, and normalize again when read as a unit direction.

## Geometric operations

- The WebAssembly bridge computes triangulation normals before export.
- Indexed triangulation: area-vector accumulation in normal calculation.
- Three-component vector: float modulus and scalar-division specialization.
- Tangential deflection sampling: circular arc sampling increments ascending parameters, then appends the exact final parameter.
- Analytic point-to-curve distance extrema and unit direction: circular endpoint projection, periodic adjustment, and the acos/asin reference-angle branches.
- Cylinder projection: circles and axial lines become linear cylinder pcurves.
- STEP face transfer: wire orientation combines bound orientation and face same-sense.
- Mesh boundary repair: sequential neighboring-pcurve endpoint ownership.

Circle samples retain their source parameters without changing the public point-array representation. Cylinder boundary replay evaluates the linear pcurve from those parameters, preserves reference endpoint ownership, and uses the existing reference Delaunay replay for equal and unequal boundary rails. This avoids inverse projection round trips and fixed row-zipper diagonals. Literal cylinder coordinate tables and the associated coordinate/signature selection have been removed; cylindrical B-spline strip donors use the existing curve-on-surface deflection sampler and structural strip topology.

Focused regressions compare against checked-in `dist/comparison-loader.js`, including GPU float32 position/triangle sets and normals. Circular strips in `0603.step`, both cylinder halves in `cubcylso.stp`, and six equal-row cylindrical faces in `4pinplug.stp` have matching triangle graphs. The translated B-spline donor regression fails the former coordinate table gate and passes the structural implementation.

This is not a claim of complete gallery parity. Other closed-cylinder, trimmed B-spline, and conical/revolved sampling paths still contain connectivity differences. For example, the remaining `0603.step` normal discrepancy is a B-spline-trimmed cylindrical face; the checked open-circle strips pass. Root-level consolidated test and browser verification remain required after concurrent changes settle.
