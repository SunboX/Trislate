# Fresh-import allocation and B-spline evaluation performance

## Scope and acceptance

This pass tested allocation changes against the existing local 0.0.49 implementation. The candidate was not retained: whole-import measurements showed no useful speedup. Production code, tests, package metadata and generated importer revisions have been restored to the previously validated 0.0.49 state. Earlier parser, face metadata, transferable geometry and opt-in browser storage work remain. Result caching stays off by default. Nothing was published, and no runtime upgrade was made.

Acceptance requires complete signed-zero-aware import digests to match, ownership and numerical regression tests to pass, and fresh-import measurements separate from storage hits. Work stays in the current checkout and branch. No fixture-specific meshing rule, geometry approximation, target count or reordered arithmetic is introduced.

## Experimental implementation (reverted)

1. Direct reference B-spline curve evaluation reuses a private pole workspace for operation-owned, read-only converted geometry. Cartesian and homogeneous storage remain separate. Every active scalar is overwritten before each reduction, and returned values are independent slices. Local knot windows are reused by exact span, with at most 256 retained windows per curve. Span selection, periodic normalization and all numerical operations retain their previous order. Foreign descriptors receive independent storage, and a new import ownership token invalidates workspaces even if the same descriptor survives between operations. Exported curve preparation still returns independent knot arrays unless the internal evaluator explicitly supplies private scratch.
2. Surface polynomial cache preparation reduces each pole block directly at its offset. This removes the temporary slice and copy-back loop. The reference basis is surface patch cache construction in B-spline surface evaluation: both rational and Cartesian paths pass a pointer into the existing pole lattice to Boehm knot-span reduction. The existing JavaScript offset reducer performs the same operations on that block.
3. Newly evaluated circular and spherical projection samples retain source/working XYZ provenance as private scalar fields. The prior path allocated two numeric snapshot arrays for each sample and copied them again when an unchanged sample crossed an ownership boundary. Scalar provenance is immutable; coordinate copies can share that private record while public reads still return fresh XYZ arrays. Re-retaining one point changes only its WeakMap entry. General retention, placed-curve registration and caller-owned array handling keep their existing path.

New regressions exercise rational/non-rational curves of degrees 1–7, span boundaries, Cartesian/homogeneous mode changes, periodic normalization, independent outputs, edited foreign data, ownership changes between imports, signed zero, exceptional scalars and coordinate edits. Offset-reduction checks also verify that adjacent pole storage is unchanged. Existing reference numerical oracles cover circle sampling, direct curve evaluation and surface grids.

## Measurement method

The control freezes the five changed existing implementation modules, plus an unchanged UV helper. A Node loader supplies those original sources at their ordinary module URLs. Both variants use this same loader transport; the candidate additionally loads its private workspace helper. The public `ReadStepFile` entry point and all remaining source/settings/input data are identical.

Seven models cover PCB, AP203 mechanical, retired gallery models and AP242 cases. Five fresh-process rounds alternate before/after order. Each process imports each model once using default settings. File reads, module initialization, explicit pre-import GC and complete-result digest creation are outside the timed call. Result hashing retains signed zero and non-finite values. These are fresh computations, independent of browser result storage.

Separate stage experiments exercise repeated reference curve evaluations and circular sampling with coordinate-copy/read ownership work. Five alternating process rounds each contain one warmup and five timed repetitions. Stage checksums supplement the geometry regressions and full-import digests; stage percentages are not whole-import speedups.

Browser measurements use fresh actual SRC import workers with `cache: false`. An independent local server supplies frozen control modules; the candidate server supplies the working source. Three alternating rounds cover LQFP64 and rear, with timing from worker construction through result receipt. This includes fetching, engine startup, import and geometry transfer, but excludes viewer creation and drawing. Each model's complete normalized result digest must match across variants.

Source tests finish before final Node timings; browser timings run after Node timings. Source/test/reference-reference hashes are checked before and after measurements. Early allocation trials affected by background system activity are exploratory and excluded from final results.

## Results

The complete candidate preserved output but failed the performance criterion. Its aggregate Node workload took **1.2% more time**, while browser changes were much smaller than the observed run variation. The earlier exploratory gains therefore do not justify shipping these changes. The candidate and its tests are preserved only as experimental evidence.

### Whole imports: v22.23.4, Apple M3 Max

Five samples per variant; positive reduction means less time.

| Model | Before (s) | Candidate (s) | Time reduction |
| --- | ---: | ---: | ---: |
| LQFP64.step | 6.750 | 6.859 | -1.6% |
| rear.stp | 10.649 | 10.727 | -0.7% |
| jack_in_the_box.stp | 5.989 | 6.062 | -1.2% |
| ESP_12.step | 2.925 | 2.969 | -1.5% |
| turbine.stp | 3.832 | 3.952 | -3.1% |
| M8 | 1.679 | 1.687 | -0.5% |
| nist_ftc_10_asme1_ap242-e2.stp | 2.684 | 2.665 | 0.7% |

The sum of seven medians changes from **34.507 s to 34.921 s**. This is a representative workload measure, not gallery wall-clock time. All **70/70** timed imports succeeded with matching complete result digests for each model. Five samples per variant do not establish a universal or statistically significant regression; they do not demonstrate a useful improvement.

### Browser workers: Chrome 156

Three samples per variant, result cache bypassed. These include worker startup, importing and transfer; they exclude viewer creation and drawing.

| Model | Before (s) | Candidate (s) | Time reduction |
| --- | ---: | ---: | ---: |
| LQFP64.step | 4.821 | 4.839 | -0.37% |
| rear.stp | 8.081 | 8.063 | 0.22% |

All **12/12** browser results matched their corresponding baseline digest after normalizing binary geometry. The sub-percent changes are within the observed run variation. The visible default-cache-off comparison also rendered LQFP64 with 1,558 faces and zero face-level mismatches.

### Targeted stages

Five process medians per variant, each after one warmup and five timed repetitions.

| Synthetic stage | Before (ms) | Candidate (ms) | Time reduction |
| --- | ---: | ---: | ---: |
| 180,000 direct reference curve evaluations | 26.711 | 25.476 | 4.6% |
| 500 circular sample/copy/read operations | 40.243 | 39.412 | 2.1% |

Stage checksums matched. These local gains did not carry through to complete imports. In particular, the preliminary approximately 10% stage gains did not reproduce at that size in the final alternating-process comparison.

## Verification and restoration

- Experimental source suite: **4,273 passed**, zero failed, 11 skipped, five TODOs.
- Baseline suite: **28 passed**, zero failed.
- All numerical, ownership, import and browser comparisons preserved output. This validates the candidate against the existing implementation on the exercised inputs; it is not a universal reference-parity claim.
- After rejection, **1,543** source/test/example/build-input hashes match the previous full-suite-validated 0.0.49 baseline exactly. That earlier consolidated run passed **4,295 tests**, with zero failures.
- Ten focused tests pass again after restoration. No experimental source helper, API, test-only assumption, version bump or changed importer revision remains installed.
- Caching is still off by default for SRC and WASM. No commit, push or publication occurred.

Raw measurements are in [the results JSON](evidence/README.md#2026-10-29-fresh-import-allocation-performance-results-json). Frozen controls, rejected candidate sources/tests, original benchmark scripts, validation hashes and logs are in [the evidence archive](evidence/README.md#2026-10-29-fresh-import-allocation-performance), with its [SHA-256/member index](evidence/README.md#2026-10-29-fresh-import-allocation-performance). Full working logs remain under `output/fresh-import-performance-20261029/`.
