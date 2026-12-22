# Strict gallery parity audit

The audit compares the public JavaScript STEP reader with the released WebAssembly
reader on identical input bytes. It loads the reference reader from `reference-builds/dist/`
by default. See [comparison builds](source-layout.md#comparison-builds) for loader discovery
and the `CAD_REFERENCE_ROOT` override.

```sh
node tools/audit-gallery-reference-parity.mjs --output /tmp/gallery-reference-parity.json
node tools/audit-gallery-reference-parity.mjs --folder step-scenes --model box.step --output /tmp/box-reference-parity.json
node tools/audit-gallery-reference-parity.mjs --folder step-scenes --strict-render --exact-attributes --parameters '{"linearUnit":"foot"}' --output /tmp/raw-reference-parity.json
node tools/audit-gallery-reference-parity.mjs --folder step-scenes --exact-result --parameters '{"linearUnit":"foot"}'
node --test test/src/tools/reference-parity-audit.test.mjs
```

The default audit covers all 48 generated STEP scenes listed under `step-scenes` in the [model manifest](../test/testfiles/models-manifest.json). The audit measures agreement between the two reported results. Use `--folder` for one manifest folder and `--model` for an exact model name or file name. Unknown folders, unmatched filters, malformed manifest counts and non-STEP entries fail explicitly.

The JavaScript reader resolves `ORIENTED_FACE` occurrences and converts
extrusion trims into the requested output unit for every caller, including
the audit and the warm-import benchmark. The audit records
disagreements with the released WebAssembly reader. In a historical comparison of the AP203 housing, that reader skipped
219 face uses and produced 88 meshes where the JavaScript reader found seven solids.
Separate regressions compared the JavaScript result with the WebAssembly result for an
equivalent in-memory encoding of the face orientations or physical trim
dimensions. [Oriented STEP face verification](plans/2026-11-19-oriented-step-face-references.md) · [Extrusion verification](plans/2026-11-19-step-extrusion-and-wire-reference.md)

## Geometry and topology

The default audit checks successful imports, equal nonzero mesh counts, exact ordered hierarchy, mesh names/colors and complete face span records. Each mesh must have valid finite position/normal arrays and valid index/span references. Geometry comparison uses a bijection of **all retained nodes**, including unused nodes and coincident nodes with distinct normals. The Euclidean tolerances are `1e-9` for positions and `1e-6` for normals.

Connectivity comparison retains node identity, face ownership, winding and triangle multiplicity. Cyclic triangle rotations and vertex/triangle ordering are permitted. Reversed triangles, changed duplicate multiplicities and changed connectivity among coincident nodes fail. A spatial hash finds candidate nodes. One-to-one attribute matching and a graph search preserve distinct nodes at coincident positions. The graph search has a one-million-attempt limit per mesh comparison. A `search-limit` result fails the audit because the search could not resolve an ambiguity within that limit. The meshes could still be equivalent.

Reports include retained/unused node counts, unmatched nodes with coordinates, nearest spatial peers and normal residuals. `positionConnectivity` independently checks the position-only graph when the joint position/normal node multiset differs. `attributes` records maximum mapped vector distances, exact scalar differences and exact Float32 scalar differences. Signed zero differences have a separate count. Float32 differences are diagnostic and do not override the stated tolerances. If the graph comparison fails, the attribute diagnostics still use a one-to-one mapping. Only the graph search can establish connectivity.

## Strict and exact comparisons

`--strict-render` additionally requires the ordered triangle stream and equal Float32 positions and normals. It treats positive and negative zero as equivalent rendering values. `--exact-attributes` instead requires `Object.is` equality for every raw double position and normal scalar, including the sign of zero. Combine both flags to require exact raw attributes and triangle order. Vertex buffer order may differ, but a complete one-to-one mapping must preserve every retained node, each triangle’s owning face and the order of its corners. Exact comparison checks raw values to distinguish between coincident nodes. Neither flag changes the WebAssembly reference.

`--parameters` accepts the same JSON object (or `null`) for both importers. Reports preserve the selected settings, strict/exact flags and a complete serialized source-result digest for every model. A raw scalar mismatch remains a failure even when its Float32 rendering is unchanged. Exact samples include explicit negative-zero flags because ordinary JSON number serialization loses that sign.

`--exact-result` compares the complete successful public results, including original buffer order, metadata and every binary64 value down to the sign of zero. It compares own-key order, descriptors and data values on plain records and ordinary arrays, including non-enumerable fields and symbols. Array checks include the length descriptor, indexed slots, extra fields and the distinction between holes and explicit `undefined`. The comparator reads property descriptors and compares accessor functions by identity. The JSON digest is retained for ordinary serialized data. A result that contains sparse arrays, circular references or values requiring executable JSON hooks reports a null digest while its descriptor comparison still runs. A `property-order` sample identifies the containing path, the first differing index among shared keys and the field name on each side. Added or missing fields and descriptor differences have their own paths. Matching successful empty results pass. An import failure gives a failing exit status. This mode applies the same ordering and precision checks used in the [historical performance comparison](plans/2026-11-18-gallery-reference-performance.md).

## Reading the report

`incidenceDifferences` identifies nodes without a candidate having the same triangle incidence per face. `candidateMappingTriangleDifference` lists oriented triangle multiplicity residuals under the diagnostic node mapping. When several nodes coincide, the diagnostic mapping can create residuals. Use the separate graph-search verdict to determine whether a valid bijection exists.

Progress goes to stderr. With `--output`, the JSON file is checkpointed after every model, with `selectedModels`, `auditedModels` and `complete` status. Check that `complete` and `equal` are both true for a successful comparison. Without `--output`, final JSON goes to stdout. Any failed import, mesh mismatch, geometry difference or exhausted graph search produces exit code 1. Import exceptions are recorded per model and do not silently remove models from the audit.

Record the source revision, reference build and import parameters with release results.
Run `--exact-result` to check the original public objects before worker transfer or
conversion to display buffers. This preserves property descriptors and full-precision values
for diagnosing the first difference.
