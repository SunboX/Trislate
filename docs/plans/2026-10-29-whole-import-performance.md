# Whole-model JavaScript import performance

## Scope

The target is the complete default `ReadStepFile` operation: decoding, parsing, linking, semantic resolution, topology transfer, healing, tessellation and output serialization. GPU frame time and baseline WASM are outside the changed implementation. Package metadata advances from 0.0.47 to 0.0.48 locally; nothing is published.

Work stays in the original checkout and branch. Acceptance requires complete, signed-zero-aware result digests to match the original importer, new ownership regressions to pass, and the repo-owned source suite to pass. No model name, topology fingerprint, target geometry count, fitted tolerance, numeric shortcut or triangle template selects behavior.

## Profiling and retained implementation

The initial rear CPU profile spends approximately 103 ms of 11.9 s in parsing. Topology snapshots, pcurve materialization, exact cache keys, geometry evaluation and garbage collection are larger targets. A separate LQFP64 profile also identifies tolerance publication and shared-wire preparation. Profiles guide experiments; their sampled times are not the final benchmark measurements.

Three changes are retained:

1. The parser consumes semicolon-delimited token records and releases completed token buffers. String/comment scanning uses reference delimiter search. Public token values, document values, offsets and recovery/error behavior remain the same. See the [parser report](2026-10-29-record-buffered-parsing-performance.md).
2. Edge-owner records share their face's read-only wire metadata. Previously each edge rebuilt seven metadata arrays, including copied singular-vertex coordinates. The face now constructs those arrays once, while edge/bound occurrence records remain distinct. Different faces retain independent metadata. Checker snapshots still copy mutable topology and vertex data into a private graph, preserving shared face metadata inside that graph.
3. Healed face-tolerance publication iterates bounds and their edges directly, avoiding a temporary flattened edge array for every face on each publication. Edge traversal, map updates, tolerance maxima and repair chronology remain the same.

The ownership basis is reference mesh face: a face owns its wire collection and incident edges reference that face. See mesh face and mesh model construction. Production consumers read the shared metadata; mesh repair replaces face-local wire lists on its independently cloned records. This change does not reuse projections across mutable range or repair contexts.

## Experiments not retained

- ASCII character-code scanning did not consistently improve real-file parsing. A generator yield per token added overhead; retained scanning yields record batches instead.
- Faster ordinary-property topology copies, shared immutable coordinate-provenance snapshots, lazy cache-key ancestor Sets and scalar pcurve copy plans were tested in isolation and together. Three alternating combined rounds across five full imports produced mixed changes: LQFP64 was 3.8% slower, rear 0.7% faster, Jack 1.9% faster, M8 0.9% slower and AP242 1.9% faster. This does not establish a consistent benefit, so these modules remain unchanged.
- A diagnostic Node adapter for the existing four-worker browser mesh transport took 15.14 s on rear and produced a different complete result digest. It was neither installed nor treated as a valid speedup. The source of that digest difference was not isolated in this performance task.

The structural face-metadata/tolerance candidate was separately measured against the already optimized parser in three alternating rounds. The sum of five import medians decreased by 1.4%. Per-model changes were LQFP64 +2.5%, rear +1.3%, Jack +2.1%, M8 +0.2% and AP242 -1.8%, where positive means less time. This is modest, limited evidence; it is not a universal speedup claim. Complete result digests matched in all 30 imports.

## Final comparison method

The final control restores the original parser/tokenizer and the two original meshing bookkeeping modules. Both variants otherwise use the same production source, references, settings and inputs. A loader selects the control modules at their ordinary dependency URLs. Both variants use the same loader transport.

Seven models cover PCB components, AP203 mechanical models, retired gallery models and AP242. Three process rounds alternate original/candidate order. Each process imports the same model sequence, once per model with default parameters. Module initialization, file reads, explicit pre-import GC and output digest creation are outside the measured call; the entire `ReadStepFile` call is inside it. Results are checked independently of timing. These are Node measurements and do not establish browser-engine performance.

The final source suite and timing results follow.

## Final results

Three alternating rounds on **v22.23.4 / Apple M3 Max** produce the following complete-import medians. All **42/42** measured imports succeed and retain the same full result digest across original and candidate sources. Source/test/distribution-reference hashes match the validated manifest before and after timing.

| Model | Original (s) | Candidate (s) | Time reduction |
| --- | ---: | ---: | ---: |
| LQFP64.step | 6.695 | 6.660 | 0.5% |
| rear.stp | 10.716 | 10.590 | 1.2% |
| jack_in_the_box.stp | 5.973 | 5.912 | 1.0% |
| ESP_12.step | 2.939 | 2.858 | 2.8% |
| turbine.stp | 3.849 | 3.788 | 1.6% |
| M8 | 1.670 | 1.654 | 1.0% |
| nist_ftc_10_asme1_ap242-e2.stp | 2.657 | 2.684 | -1.0% |

The sum of these seven medians decreases from **34.500 s to 34.145 s (1.0% less time)**. This sum is a representative workload measure, not gallery wall-clock time. ESP_12 improves by 2.8%; most other changes are small and overlap ordinary run variation. AP242 is 1.0% slower. With three samples per variant, this does not establish a universal or statistically significant end-to-end speedup.

The larger 3–6% gains in the earlier parser-isolation import trials did not reproduce in this final comparison. Those preliminary whole-import observations are superseded by this table. The parser-only time reductions (about 15–20% on several larger files) and parser-process peak-RSS reductions remain separate results; they must not be presented as whole-import gains.

The whole-model speed goal therefore yields a modest measured improvement, not a large acceleration. The dominant geometry evaluation, healing, projection and tessellation costs remain. The linked fixed-integer floor-division technique does not address those costs.

## Verification

- `npm run test:src`: **4,256 passed, zero failed**, 11 skipped, 5 TODO. This run includes the new parser, tokenizer, benchmark-tool and face-owner ownership regressions.
- `npm run test:baseline`: **28 passed, zero failed**.
- Seven focused owner/snapshot/order tests pass before the full source run.
- Parsed documents and eager tokens each match 5,832 strict/recovery comparisons. Another 900 malformed-input mutations preserve parser results or error class/message.
- Every final timed import compares all serialized geometry buffers, normals, triangle indices, hierarchy and metadata through a signed-zero-aware digest. Counts alone are not the acceptance criterion.
- Source, tests and distribution references remain unchanged across final verification and timing.

Raw samples, frozen control/source hashes and experimental comparisons are in [the results JSON](evidence/README.md#2026-10-29-whole-import-performance-results-json). Portable evidence is in [the archive](evidence/README.md#2026-10-29-whole-import-performance), with its [SHA-256/member index](evidence/README.md#2026-10-29-whole-import-performance). Full verbose suite logs remain under `output/import-performance-20261029/`. No commit, push, publication or browser/GPU performance claim is made.
