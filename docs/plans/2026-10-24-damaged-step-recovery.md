# Damaged STEP recovery

## Objective and scope

The October 2026 investigation used [2,590 archived STEP files](evidence/README.md#archived-recovery-inputs).
It started with inputs that the WebAssembly reader could render. Recovery rules depend on
STEP grammar, reference identity, shape ownership and the geometry required for each face.
The investigation left the input files unchanged. Current [recovery tests](../../test/src/api/step-recovery.test.mjs)
create damaged records and geometry in memory.

## First divergences and reference evidence

- Most initial WASM-only successes parse and link, but their product definition
  chain does not resolve to a representation. The JavaScript semantic builder
  retained only product nodes and consequently meshed nothing. Reference experiments
  with code-owned translated triangular and rectangular surfaces show that malformed
  `PRODUCT_DEFINITION` and `PRODUCT_DEFINITION_SHAPE` metadata can still transfer SDR
  geometry. STEP root selection and
  STEP representation transfer provide separate shape transfer paths. The new
  free roots require an explicit SDR and avoid already-owned representation closures.
- STEP lexical grammar uses case-insensitive lexing and accepts leading-decimal
  reals. The JavaScript scanner previously rejected or misclassified those tokens.
- Reference STEP parameter grammar has error productions for records and arguments.
  The JavaScript parser previously rejected the whole exchange at the first bad
  record. Recovery now skips damaged records at lexical boundaries; quoted strings
  and comments are never scanned as possible replacement entities. Complete records
  before a truncated ending remain available, with diagnostics.
- STEP entity resolution reports missing references while
  leaving absent fields null. The JavaScript linker previously threw globally.
  Recovery retains independent entities. A two-pass identity table also avoids
  recursive traversal of arbitrarily long inter-entity reference chains.
- STEP face construction rejects null or unconvertible supports before
  constructing wires and continues past unreadable bounds. Topology extraction
  now respects those boundaries, keeps readable sibling geometry, and requires
  finite geometric vertices rather than making missing points into origin vertices.

## Public behavior

`ReadStepFile` enables syntax and reference recovery by default. Pass `{ recover: false }`
as the third argument for strict syntax and reference linking. Successful recovery
reports a `diagnostics` array. Intact inputs keep their previous result shape. Low-level parser/linker calls remain strict unless recovery is requested.
Free shape transfer is independent of syntax recovery and does not promote arbitrary
unreferenced surfaces. No WASM fallback, external service, or runtime fixture lookup
is used by the JavaScript importer.

Recovery is partial import, not CAD validity, healing completeness, or full reference
parity. Invalid or unsupported faces can be omitted. Unsupported surface conversions,
wire algorithms, and expensive meshing cases remain identifiable in the audit.

## Verification

Code-owned regression tests exercise malformed records before valid geometry,
unresolved optional references, truncated strings/comments and section endings,
case-insensitive keywords, leading-decimal numbers, long cyclic reference chains,
missing geometric vertices/supports, unreadable face bounds, and unique SDR ownership.
Reference comparisons for varied triangular and rectangular surfaces verify exact
positions and normals, oriented connectivity, triangle order, and unused-node retention.
Metadata labels on damaged ownership chains are not claimed to match reference output.

The focused regression tests passed, including reference comparisons with millimeter
and inch-based input. `CAD_TEST_CONCURRENCY=12 npm run test:src` completed
with 3,664 passes, zero failures, 11 skips, and five TODOs (3,680 reported tests).
`npm run test:baseline` completed with 28 passes and zero failures. These two
repository scripts covered all test files selected by the consolidated suite at that revision.
`git diff --check` also passed. The local package version was 0.0.43. No package was published.

## Corpus browser results

The 24 October browser pass attempted all 2,590 files with the public JavaScript
compare worker, checked finite mesh buffers and index bounds, rendered each
usable result with Three.js/WebGL, and measured foreground pixels at 128×96.
Each import had a 60-second audit deadline. WASM outcomes use the unchanged
23 October baseline. This deadline is a test-harness limit, not a library timeout.

| Measurement | Before | After |
| --- | ---: | ---: |
| Visible JavaScript previews | 92 | 1,248 |
| Controls visibly rendered in JavaScript | 0 / 17 | 17 / 17 |
| Former WASM-only successes now visible in JavaScript | 0 / 1,127 | 1,022 / 1,127 |
| All WASM-renderable inputs also visible in JavaScript | 49 / 1,176 | 1,071 / 1,176 |

After outcomes: 1,248 visible, 1,163 empty, 45 blank frames, 129 rejected, one
invalid-buffer/render error, and four audit timeouts. A blank frame is dependent
on camera and resolution; for example, separate tiny bodies far apart can
produce correct mesh buffers but no foreground pixel at thumbnail resolution.
Two earlier previews relied on the old missing-point-to-origin behavior and are
now omitted rather than preserving fabricated geometry.

The archived per-file results (`aa341edd92a0:docs/plans/2026-10-24-damaged-step-recovery-results.json`)
retain before, after, WASM status, recovery diagnostics, timings, and pixel counts.
The [archive index](evidence/README.md#archived-recovery-inputs) includes the JSON checksum.
The paired browser contact sheets were local artifacts outside version control.

The remaining WASM successes require additional reference-derived surface/wire
conversion and meshing work; rendering success here does not establish that all
surviving geometry, normals, connectivity, hierarchy, or colors match WASM.

## Scientific numeric arguments

The case-insensitive real token accepts an exponent after at least two mantissa characters, counting a leading sign or decimal point. Thus `+1E-14`, `1.E-14` and `01E-14` are reference reals. The raw JavaScript parser also preserves the numeric value of `1E-14` for its callers. During linking, the reference reader sees a miscellaneous argument in that slot. Both the direction and Cartesian-point readers retain zero for that unreadable component. This distinction applies to both direction and point records.

An unsigned exponent such as `1E2` is one reference TYPE token. If the comma following it has already been scanned when the grammar reduces the error, the reader appends the next token's text to the retained error text. The recovered list preserves this distinction between integer and real fields. The parser stores a second view only on affected lists, and the raw document can be structured-cloned before linking. The tests compare numeric, quoted and typed arguments, compiled cylinder frames, integer spline degrees and complete public meshes. [Transfer tests](../../test/src/step/reference-exponent-parameters.test.mjs)
