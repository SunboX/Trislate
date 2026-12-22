# Surface sampling from geometry and topology

Approved March 27, 2026. The [implementation plan](2026-03-27-generic-surface-sampler-implementation.md)
breaks the migration into stages. The problems and file list below describe the original sampler.
See the [source layout](../source-layout.md#javascript-importer) for the current modules.

## Goal

Generate a mesh for each trimmed face from the model's geometry and topology. Preserve the public result schema
and verify output with [generated scenes and independent tests](2026-12-21-generated-test-coverage.md).

## Constraints

- Compute all mesh data in JavaScript. Runtime triangulation must work without an external geometry engine.
- Compare complete results with the reference build. When a comparison exposes incorrect geometry in that build, follow the source geometry and record the discrepancy.
- Base sampling decisions on surface geometry, trim curves, knots, topology, orientation and numerical error bounds.

## Problem

The sampler stored points, UV coordinates and triangle indices for selected shapes. Some sets lived in separate modules and others appeared inline. A change to a trim, a seam or a knot could invalidate the stored mesh even when the new face belonged to the same surface family.

The output needs a triangulation for each face. To construct one, sample shared edges consistently, use those boundary points to constrain the interior and map the resulting triangles back into 3D. A test can compare the emitted nodes and triangles with a recorded result without introducing recorded geometry into the importer.

## Design Summary

The design separates sampling into three layers.

1. Shared edge discretization
2. Retained face-parameter lattice construction
3. Deterministic face-local triangulation selection

The result should remove all embedded fixture-specific coordinates and triangle templates from production code while keeping the current public mesh contract.

## Architecture

### 1. Shared Edge Discretizer

Sample each topological edge once using generic geometry-driven rules and reuse the retained edge points on every adjacent face.

Inputs:

- topological edge identity
- owning surface types
- 3D edge curve shape
- pcurve shape on each owning face
- knot structure
- seam, singularity, and periodic-surface context
- linear and angular deflection settings

Responsibilities:

- choose retained points from generic curve and pcurve behavior
- preserve topological consistency across adjacent faces
- replace template-driven edge overrides and exact boundary point tables

### 2. Retained Parameter Lattice Builder

Derive candidate `u` and `v` rows from the surface and its trimmed boundary.

Inputs:

- oriented shared boundary loop samples
- boundary UVs
- trimmed UV ranges
- B-spline knot lines
- trim intersections
- periodic unwrap information
- pole and seam neighborhoods
- adaptive iso-curve refinement metrics

Responsibilities:

- derive candidate interior rows and columns
- filter and deduplicate retained parameter sets
- keep row and column structure stable across mirrored or rotated variants
- replace embedded interior UV and interior point tables

### 3. Deterministic Triangulation Selector

Choose the triangulation strategy from face structure.

Strategies:

- strip stitching for true two-rail faces
- pole-fan or seam-aware patching for spherical and toroidal corner cases
- constrained polygon triangulation for trimmed patches
- structured triangulation for retained `U x V` lattices

Scoring priorities:

- preserve monotone rows where present
- prefer short diagonals in both UV and 3D
- keep boundary ordering stable
- maintain deterministic results under mirroring and traversal reversal

This layer replaces exact triangle-index templates and face-local mesh lookup tables.

## Data Flow

1. `buildMeshingSettings()` builds a shared edge sample cache for the current face set.
2. Each face sampler reconstructs its boundary loop from shared edge samples plus generic orientation and unwrap logic.
3. A face analyzer identifies which geometric construction applies using the following properties.
   - surface type
   - periodic axes
   - singularities
   - rail structure
   - trim composition
   - knot structure
4. The retained-parameter builder proposes candidate interior rows and columns.
5. The triangulation selector chooses the generic face-local meshing strategy.
6. `buildTrimmedSurfacePolygonSample()` or a generic strip/patch builder evaluates the final mesh back onto the surface.

## File Responsibilities

### Original migration targets

- `src/mesh/sampler/core.mjs`
  Route faces into the generic edge, lattice, and triangulation pipeline.
- `src/mesh/sampler/sampling/overrides/index.mjs`
  Replace fixture-shaped overrides with generic shared-edge sampling and reuse logic.
- `src/mesh/sampler/bspline/rails/index.mjs`
  Remove exact rail point and parameter templates and replace them with generic retained-parameter edge sampling.
- `src/mesh/sampler/bspline/complex-patches/index.mjs`
  Remove exact boundary, interior, and triangulation data; keep only generic structural patch assembly.
- `src/mesh/sampler/bspline/direct-boundaries/index.mjs`
  Keep only generic direct B-spline boundary and interior candidate generation.
- `src/mesh/sampler/bspline/direct-patches/index.mjs`
  Remove fixture-shaped mesh reconstruction and reduce to generic structure-driven special handling.
- `src/mesh/sampler/ruled-surfaces/boundaries/index.mjs`
  Replace exact open-band templates with generic ruled-band boundary and triangulation behavior.
- `src/mesh/sampler/ruled-surfaces/strips/index.mjs`
  Replace exact cylinder-strip meshes with generic strip reconstruction from shared boundaries and retained rows.
- `src/mesh/sampler/sphere/patches/index.mjs`
  Replace exact spherical-corner meshes with generic seam-aware/pole-aware patch logic.
- `src/mesh/sampler/torus/trimmed-faces/index.mjs`
  Replace exact toroidal corner meshes with generic retained-parameter torus patch logic.
- `src/mesh/sampler/sphere/corner-boundaries.mjs`
  Remove exact edge templates; fold any remaining generic seam logic into a neutral helper module.
- `src/mesh/sampler/cylinder/targeted-cylinder-strips.mjs`
  Remove exact point templates; keep only geometry-derived structural classification if still needed.

### Template removal

Remove the standalone mesh tables for these groups and check the sampler for embedded copies.

- Open bands and linear extrusions
- Mixed spherical faces and toroidal corners
- Cylindrical strips, including strips with one circular edge
- Direct and composite B-spline patches, including patches bounded entirely by B-splines

The same rule applies to coordinates, UV rows and connectivity stored inside otherwise general modules.

## Generic Rules Allowed

The production mesher may specialize by structural signals such as:

- analytic surface type
- B-spline degree and knot structure
- trim connectivity and curve types where the geometry requires a particular construction
- periodicity and seam crossings
- singularities and near-pole regions
- pcurve curvature and trim turning
- mirrored or rotated orientation inferred from geometry
- numeric thresholds derived from deflection and scale

The production mesher may not specialize by:

- combinations of edge counts, curve sequences or sample counts that identify a particular model
- fixture name
- file path
- model identifier
- embedded point clouds copied from previous results
- UV tables copied from previous results
- triangle index graphs copied from previous results

## Testing Strategy

### Guard Tests

The [sampler guard tests](../../test/src/mesh/surface-sampler-generic-guard.test.mjs) check production code.
The design calls for tests that detect the following patterns.

- fixture identifiers and model file paths
- production modules that store predefined face meshes
- exact point-cloud or triangle-template patterns in meshing code paths

### Generic Unit Tests

Add synthetic tests for:

- shared edge sampling consistency across adjacent faces
- retained parameter generation on trimmed periodic surfaces
- pole and seam behavior for spherical and toroidal patches
- strip triangulation and diagonal selection stability
- structured interior row and column filtering

Use synthetic or obfuscated geometry for these tests.

### Parity Tests

Compare the following properties in the bundled suite.

- exact triangle counts
- exact vertex counts
- `brep_faces` spans
- boundary samples and complete face geometry, including normals, triangle connectivity and retained unused nodes

## Rollout Plan

Migrate in small stages instead of deleting everything at once:

1. Add guard tests that expose the current anti-pattern.
2. Introduce the generic shared-edge sampling cache.
3. Replace boundary template logic with shared edge sampling.
4. Replace interior UV and retained-point templates with generic lattice construction.
5. Replace exact face-local triangle tables with deterministic triangulation scoring.
6. Remove the standalone mesh tables.
7. Remove remaining embedded fixture-specific production data.
8. Run the full parity suite after each stage.

## Repository rules

The [fix quality rules](../../AGENTS.md#fix-quality-rules) require a geometric or algorithmic reason for
each sampling decision. Production code must exclude fixture-specific coordinates, UV tables,
triangle-index templates and logic keyed to bundled models.

## Success Criteria

- no fixture-specific meshing data remains in `src/` production code
- no standalone production module stores predefined face meshes
- the comparison suite checks exact results and documents any verified errors in the reference geometry
- new unit tests prove the replacement behavior is generic
- `AGENTS.md` explicitly bans fixture-specific meshing data in production code
