# Record-buffered STEP parsing performance

## Scope and acceptance criteria

This change optimizes the plain JavaScript STEP parser in `src/`. Work stays in the current checkout and branch. The initial working tree was clean. Package metadata advances from 0.0.47 to 0.0.48; this is a local change, with no publication.

Acceptance requires identical parsed document values, entity order, shared document references, token offsets, recovery diagnostics and strict errors; the repo-owned source suite must pass. Final benchmarks compare the frozen original parser/tokenizer with the candidate in alternating processes, after verification finishes. Full-import timings must preserve result digests and remain separate from parsing timings. No meshing rule or numeric geometry operation changes.

## Applicability of the linked division algorithm

[Ben Joffe's article](https://www.benjoffe.com/fast-floordiv) describes constant-divisor signed integer floor division using wide integer multiplication and shifts. The STEP scanner does not perform that operation. Geometry uses floating-point divisions with numeric parity constraints. Applying integer shifts or an approximate reciprocal there would change the arithmetic contract. This implementation therefore takes a different approach: reduce the live token set and use reference string delimiter searches.

## Implementation

`scanStepTokenRecords` scans through one semicolon-delimited token record per generator yield. String and comment readers handle their contents before record boundaries are considered, so a quoted semicolon is never a boundary. The parser buffers record lookahead and retains the current record for recovery. Completed records are released while the parsed document continues to own its ordinary entities and sections. Memory still scales with the input and parsed document; this is not streamed file I/O or an asynchronous parser.

`tokenizeStep` retains its eager array API. The parser still validates the complete exchange. If parsing fails first, it finishes lexical scanning before propagating that error, preserving the earlier eager tokenizer's lexical-error precedence. The existing exchange-terminator rule still ignores trailing application data.

Strings and block comments use `String.indexOf` to find delimiters. String values are sliced by span, with doubled apostrophes decoded as before. ASCII character-code loops did not show a consistent real-file improvement and were discarded. A generator yield per token was also discarded in favor of record batches. Preliminary or contended timing samples are excluded from final results.

## Reproduction

For a new measurement, use the generated gear assembly. The historical timings apply only to the original inputs.

```sh
node --expose-gc tools/benchmark-step-pipeline.mjs --mode=parse --iterations=9 --warmup=3 test/testfiles/step-scenes/gear-array.step
node --expose-gc tools/benchmark-step-pipeline.mjs --mode=tokenize --iterations=9 --warmup=3 test/testfiles/step-scenes/gear-array.step
node --expose-gc tools/benchmark-step-pipeline.mjs --mode=import --iterations=1 --warmup=0 test/testfiles/step-scenes/gear-array.step
```

The tool accepts `--module=path` for a frozen implementation and `--output=path` for machine-readable evidence. File reads, parser text decoding, explicit GC and digest generation are outside the timed interval. Full imports include their ordinary byte decoding and tessellation. Digests include Maps, signed zero and non-finite numbers. An unsuccessful import or unstable repeated output aborts the benchmark.

These measurements concern CPU import/tessellation, not GPU frame time, and do not establish browser-engine performance.

## Verified results

Measurements use v22.23.4, Apple M3 Max (arm64), with three alternating process rounds. Parser rows contain 27 timed samples per variant after three warmups per process; full imports contain three timed samples per variant, without warmup imports. Every before/after digest matches.

### Parsing only

| Model | Before (ms) | After (ms) | Time reduction |
| --- | ---: | ---: | ---: |
| LQFP64.step | 91.10 | 74.24 | 18.5% |
| rear.stp | 119.82 | 96.79 | 19.2% |
| ESP_12.step | 94.34 | 75.89 | 19.6% |
| M8 | 19.33 | 19.50 | -0.9% |
| nist_ftc_10_asme1_ap242-e2.stp | 39.16 | 33.12 | 15.4% |
| cube.stp | 0.44 | 0.28 | 36.9% |

### Preliminary complete-import observations (superseded)

| Model | Before (s) | After (s) | Time reduction |
| --- | ---: | ---: | ---: |
| LQFP64.step | 7.226 | 6.779 | 6.2% |
| rear.stp | 11.308 | 10.950 | 3.2% |
| M8 | 1.779 | 1.751 | 1.6% |
| nist_ftc_10_asme1_ap242-e2.stp | 2.698 | 2.761 | -2.3% |

The canonical [whole-import comparison](2026-10-29-whole-import-performance.md) supersedes this table. This earlier parser-isolation experiment used the control loader only for the original variant; the final comparison uses the same loader transport for both variants and did not reproduce these larger gains. These three-sample import medians are limited evidence. The AP242 representative is 2.3% slower, so this does not establish a universal full-import speedup. The initial rear CPU profile attributes approximately 103 ms of 11.9 s to parsing; most work remains in topology, projection, healing and meshing. Whole-model optimizations are evaluated separately.

### Parser process peak RSS

| Model | Before (MiB) | After (MiB) | Reduction |
| --- | ---: | ---: | ---: |
| LQFP64.step | 213.0 | 128.4 | 39.7% |
| rear.stp | 268.3 | 145.0 | 45.9% |
| M8 | 92.5 | 78.9 | 14.7% |

Peak RSS uses the median of three fresh parser-only processes per variant. It includes Node and the parsed document, excludes digest serialization, and does not describe whole-import peak memory.

## Verification

- `npm run test:src`: 4,251 passed, zero failed, 11 skipped, 5 TODO.
- The separately added benchmark-tool checks pass; the final focused parser/tokenizer/tool run passes all 16 checks.
- Parsed documents match via deep strict comparison over 2,880 repository STEP file paths in strict and recovery modes, plus 72 synthetic cases: 5,832 comparisons. Eager tokenizer results independently match the same 5,832 cases.
- Another 900 deletion, insertion and truncation mutations match the original parser, including error class and message.
- All 24 complete timed imports match signed-zero-aware before/after result digests.
- Production source hashes are unchanged during the completed suite and final timing. Test-only formatting changes after suite discovery are covered by the final focused run.

Detailed measurements are in [the results JSON](evidence/README.md#2026-10-29-record-buffered-parsing-performance-results-json). Final source and experiment evidence is retained with the whole-import performance report.
