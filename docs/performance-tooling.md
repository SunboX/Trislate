# Import performance and regression checks

Use the full-result digest to preserve geometry and metadata while optimizing the JavaScript importer.
Measure allocations in Node, confirm execution time in Chrome and compare individual stages with
the [WebAssembly reference build](source-layout.md#comparison-builds). The [browser benchmark guide](browser-benchmarking.md) covers the
interactive pages and cold starts.

The [1.3.1 measurements](plans/2026-12-24-import-speed-1.3.1.md) cover a large library of electronic components, faces with many holes, long outlines and large models.
The [1.3.0 progress measurements](plans/2026-12-24-import-progress-1.3.0.md) show how closely the reported progress follows the time.
The [1.2.2 measurements](plans/2026-12-23-first-imports-1.2.2.md) cover first imports in all formats, repeated imports and the calculations that they no longer need.
The [1.2.0 loading measurements](plans/2026-12-23-module-loading-1.2.0.md) show how long a worker takes from its start to the first model and what a gallery page displays.
The [0.0.95 gallery measurements](plans/2026-12-22-gallery-imports-0.0.95.md) cover first imports on the comparison page in all formats and folders.
The [0.0.94 STEP measurements](plans/2026-12-22-step-import-0.0.94.md) compare concurrent gallery loads with isolated STEP imports.
Earlier reports cover [0.0.84 wire intersections](plans/2026-12-19-step-import-0.0.84.md), cold imports in [0.0.83](plans/2026-12-19-step-import-0.0.83.md), [0.0.82](plans/2026-12-19-step-import-0.0.82.md), [0.0.81](plans/2026-12-19-step-import-0.0.81.md) and [0.0.80](plans/2026-12-19-step-import-0.0.80.md), and [0.0.79 gallery and warm imports](plans/2026-12-19-step-import-0.0.79.md).

## Ground rules

1. **Keep the public result identical.** Run the full digest comparison before merging a performance change. Reuse a computed value only while every relevant input and dependency remains unchanged. Preserve binary64 operation order wherever a result feeds geometry.
2. **Measure the plain modules in Chrome.** The files in `src/` are what users run. Do not measure a bundled or minified copy. In earlier tests a 13% improvement in Node gave a 3% improvement in Chrome. Another change to pcurve copying improved Node performance but slowed Chrome by 15% because V8 made different inlining decisions.
3. **Confirm hotspots.** The JS Self-Profiling API can overstate time in small functions. Check the [DevTools Protocol profile](browser-benchmarking.md#confirm-a-hotspot-before-optimizing-it) and run a paired timing measurement before accepting a change.
4. **Use geometric criteria.** Derive each decision from topology, tolerances or the underlying numerical method. The [fix quality rules](../AGENTS.md#fix-quality-rules) apply even when the candidate passes every digest check.

## Independent feature tests

For each change, construct a small input that isolates the geometry or format rule and check the expected result directly. The [rectangular extrusion test](../test/src/api/rectangular-extrusion-dimensions.test.mjs) verifies physical corners, normals and dimensions across units. The [wireframe test](../test/src/api/standalone-wireframe.test.mjs) builds a separate representation and checks the exported edges. Both tests run independently of gallery files.

The [STEP recovery tests](../test/src/api/step-recovery.test.mjs) build a planar face in memory, then introduce malformed records, broken references and missing geometry. The [assembly tests](../test/src/api/assembly-recovery.test.mjs) check that broken metadata leaves product placement and units intact. The [VRML feature tests](../test/src/api/vrml-features.test.mjs) build independent scene graphs to check material scope, placement, winding and invalid indices.

```bash
node --test test/src/api/rectangular-extrusion-dimensions.test.mjs test/src/api/standalone-wireframe.test.mjs
node --test test/src/api/step-recovery.test.mjs test/src/api/assembly-recovery.test.mjs test/src/api/vrml-features.test.mjs
```

The importer skips some computations after a cheap test has proven that they cannot change the result. The tests for
[shared vertices](../test/src/brep/shared-vertex-separation.test.mjs), [line notches](../test/src/brep/planar-line-notches.test.mjs)
and [coaxial circles](../test/src/mesh/coaxial-circle-stations.test.mjs) run the complete computation on the same inputs and require
equal results. Many of these inputs lie next to the limit of the shortcut. The [VRML token tests](../test/src/api/vrml-tokens.test.mjs)
compare the tokenizer with a version based on regular expressions.

```bash
node --test test/src/brep/shared-vertex-separation.test.mjs test/src/brep/planar-line-notches.test.mjs test/src/mesh/coaxial-circle-stations.test.mjs test/src/api/vrml-tokens.test.mjs
```

The time for a face should grow evenly with its holes and edges, and the time for a model with its faces and bodies. The tests for
[many holes](../test/src/mesh/many-holes-preparation.test.mjs), [long outlines](../test/src/brep/long-wires.test.mjs),
[many bodies](../test/src/mesh/enclosed-face-bounds.test.mjs) and [healed tolerances](../test/src/mesh/shared-wire-healing-publication.test.mjs)
count basic operations instead of measuring times, so they give the same answer on every machine.

```bash
node --test test/src/mesh/many-holes-preparation.test.mjs test/src/brep/long-wires.test.mjs test/src/mesh/enclosed-face-bounds.test.mjs test/src/mesh/shared-wire-healing-publication.test.mjs
```

[Generated faces](../test/src/helpers/wire-combinations.mjs) have a known area and a known border. The tests for
[closed surfaces](../test/src/mesh/closed-surface-wires.test.mjs), [closed profiles](../test/src/mesh/extruded-profile-seams.test.mjs),
[imprecise vertices](../test/src/mesh/imprecise-vertices.test.mjs), [borders with steps](../test/src/mesh/stepped-borders.test.mjs),
[edges that run back on themselves](../test/src/mesh/retraced-edges.test.mjs) and [outlines that touch themselves](../test/src/mesh/touching-outlines.test.mjs) compare both with the mesh and reject folded triangles. Others check on which side a face lies: on
[revolved](../test/src/mesh/revolved-lines.test.mjs) and [extruded lines](../test/src/mesh/extruded-lines.test.mjs), on
[trimmed surfaces](../test/src/mesh/trimmed-surfaces.test.mjs) and [without any edges](../test/src/mesh/faces-without-edges.test.mjs).

The tests for [shared rings](../test/src/mesh/shared-rings.test.mjs) and [neighboring surfaces](../test/src/mesh/neighboring-surfaces.test.mjs)
join two generated faces at a ring of circles or spline curves. The ring crosses the cuts of both surfaces, and no gap may be left between them.
[Tubes](../test/src/mesh/closed-surface-rings.test.mjs) end in a ring at which several faces begin, in files with different units and accuracies.
Whole solids must be closed and have the right area and volume in every notation that a file allows. The tests write
[turned solids](../test/src/mesh/turned-solids.test.mjs), [drilled blocks](../test/src/mesh/drilled-blocks.test.mjs),
[columns with an elliptic outline](../test/src/mesh/extruded-ellipse-walls.test.mjs), [columns with arcs](../test/src/mesh/extruded-arcs.test.mjs)
and [oblique cuts](../test/src/mesh/oblique-cuts.test.mjs). Turned bodies get special attention where they
[reach their axis](../test/src/mesh/turned-tips.test.mjs), use a [circle around its own diameter](../test/src/mesh/turned-diameters.test.mjs), have
a [notch between two tips](../test/src/mesh/notched-turned-bodies.test.mjs) or
[end in an oblique plane](../test/src/mesh/oblique-turned-cuts.test.mjs).

## Exact output across the gallery

The [manifest](../test/testfiles/models-manifest.json) lists 48 STEP models in `step-scenes` and 19 VRML models in `vrml-scenes`.
After changing the scene definitions, regenerate the affected files and run `npm run generate:model-manifest`.

- Run `npm run generate:step-scenes` to rebuild the STEP models from their [geometry definitions](../tools/generate-step-scenes.mjs). Check the [scene tests](../test/src/compat/generated-step-gallery-parity.test.mjs) and compare the resulting digests.
- Run `npm run generate:vrml-scenes` to rebuild the WRL files from the [VRML definitions](../test/helpers/vrml-scenes.mjs). Run `node --test test/src/api/vrml-scenes.test.mjs` to verify their contents, meshes and placements.

[`tools/perf/parity-digest.mjs`](../tools/perf/parity-digest.mjs) hashes the complete `ReadStepFile` result for the 48 generated models in `step-scenes`. The tool tags negative zero before serializing each result to JSON and calculating its SHA-256 digest. The following three parameter sets yield 144 entries.

| Set | Output unit | Linear deflection | Angular deflection |
| --- | --- | --- | --- |
| `null` | Default | Default | Default |
| `abs15` | Default | 15 output units | 3 radians |
| `inch` | Inches | 0.001 times the mean of the three bounding-box dimensions | 0.65 radians |

```bash
npm run perf:digest -- compute --out /tmp/candidate.json --jobs 3
```

```bash
npm run perf:digest -- compare tools/perf/reference-digests.json /tmp/candidate.json
```

- `compute` uses the current checkout. Pass `--src <root>` to digest a work copy, which is any directory containing `src/`.
- `--models step-scenes/box.step,step-scenes/gear.step`, `--folders step-scenes` and `--sets null,abs15` select a subset for quick checks.
- A complete match prints `compared 144, differing 0` with no missing entries. Check the count and missing-entry report as well as the exit status.

The current baseline covers the generated scenes. The archived digest file preserves the earlier gallery hashes from 0.0.75, which also matched 0.0.84.

- In the historical 233-model comparison, 228 outputs matched the shipped WebAssembly build. The five differences were all in the retired AP203 gallery. The JavaScript importer follows the STEP geometry for `filler`, `piston`, `socks`, `st203-bapl` and `tork` where the comparison build omits or distorts geometry.
- Update the stored digests only for intentional, verified output changes. Document the source geometry and evidence that justify each change.

## Compare STEP mesh buffers

[`tools/perf/reference-corpus.mjs`](../tools/perf/reference-corpus.mjs) reads the 48 generated STEP files under
`test/testfiles/`. It compares mesh positions, normals and indices under the same three parameter sets.
The comparison treats positive and negative zero as equal because the WebAssembly reader can lose
the sign of zero during JSON transfer. The [archived recovery runs](plans/evidence/README.md#archived-recovery-inputs) used a different input set.

Use `/tmp/work/base` for the [baseline copy](#work-copies) and `.` for the candidate. Keep the
baseline and candidate reports separate from the full-result digest files.

```bash
npm run perf:reference -- compute wasm --out /tmp/wasm-meshes.json
npm run perf:reference -- compute /tmp/work/base --out /tmp/base-meshes.json
npm run perf:reference -- compute . --out /tmp/candidate-meshes.json
npm run perf:reference -- report /tmp/wasm-meshes.json /tmp/base-meshes.json /tmp/candidate-meshes.json --list
```

- `report` counts exact entries, gains and losses. It lists slowdowns above both one second and three times the baseline duration. `--list` also shows changed entries where neither JavaScript result matches WebAssembly.
- `files` takes the WebAssembly report and one JavaScript report and lists differences for comparable WebAssembly entries.
- `--filter <regexp>` selects files by path and `--jobs` sets the number of child processes.
- Investigate every lost match. Check the source file and the algorithms responsible for the first discrepancy. Some WebAssembly results omit or distort valid faces.

## Node measurements

Pass absolute paths or paths relative to `test/testfiles/`. Check the applicable geometry families before reporting a speedup.

| Workload | Representative inputs |
| --- | --- |
| Individual solids | `step-scenes/box.step`, `step-scenes/hexagonal-prism.step`, `step-scenes/stepped-sleeve.step` |
| B-spline surfaces | `step-scenes/spline-canopy.step`, `step-scenes/spline-panel.step`, `step-scenes/spline-ribbon.step` |
| Gears and repeated geometry | `step-scenes/gear.step`, `step-scenes/gear-array.step` |

| Script                                                                                     | What it does                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run perf:alloc -- [--src root] [--mode self\|callers\|inclusive] [--top 40] <models>` | MB allocated per import (V8 heap sampling, collected objects included) and the top allocation sites. `callers` charges builtin allocations such as `slice`, `Map` and `getOwnPropertyNames` to the calling script function. Runs with a 1 MB semi-space. |
| `npm run perf:pair -- <base-root> <cand-root> [--rounds 4] [--runs 2] <models>`            | Median time per model and in total, alternating fresh processes with a 1 MB semi-space.                                                                                                                                                     |
| `npm run perf:profile -- <model> <out.cpuprofile> [--src root]`                            | V8 CPU profile (200 µs) of two warm src imports.                                                                                                                                                                                                     |
| `node tools/perf/node-profile.mjs <model> <out> --wasm [loader.js]`                        | The same for a WASM build.                                                                                                                                                                                                                               |

Every gallery worker starts without compiled code. Most models finish before V8 has optimized the functions they need, so a change that
speeds up warm imports can leave the times on the page unchanged. Measure fresh processes or workers as well. On macOS,
`/usr/bin/time -l node <script>` reports the instructions that a process has retired. For cold imports of a whole folder this number
varied by about 0.25% between runs, even while other programs kept the CPU busy. It shows whether a small change saves work.
Confirm the effect on time in Chrome.

Allocation is the most load-independent metric. The cost model behind it, about 0.4 ms of GC per allocated MB together with the HeapNumber boxing triggers, is in the memory notes. In short, a double gets boxed when it meets `undefined` or `null` at a join, when it is passed to builtins, or when it is passed to functions too large to inline (more than about 460 bytecodes).

The heap sampler charges an inlined callee's allocations to the outermost optimized function. Confirm a site by changing it and measuring again.

## Analyze CPU profiles

This works on Node profiles and on Chrome CDP profiles alike. Busy time excludes `(idle)`.

```bash
npm run perf:cpuprofile -- self prof.cpuprofile 40
```

```bash
npm run perf:cpuprofile -- under prof.cpuprofile parseStep 30
```

| Command                                          | Output                                                                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `self <profile> [top]`                           | Self time per function, with builtins, GC and VM states in brackets.                                                            |
| `inclusive <profile> [top] [filter]`             | Inclusive time per script function, counting recursive calls once per sample.                                           |
| `under <profile> <function> [top] [excluded]`    | Inclusive time per function inside the named function's subtree, optionally without samples below `excluded`.              |
| `callers <profile> <f1,f2,...> [top]`            | Time inside a set of functions, charged to the first script caller outside the set.                                        |
| `diff <base> <candidate> [top]`                  | Self-time changes between two profiles.                                                                                    |

Both environments run the plain modules, so every label names the source file and line.

## Profile the WebAssembly reader

An ordinary `--wasm` run uses the released reader in `reference-builds/dist/`.
To see function names in V8 profiles, use a WebAssembly build with function names
and pass the absolute path of its JavaScript loader after `--wasm`.
Set `PROFILE_LOADER` to that path for the following commands.

```bash
node tools/perf/node-profile.mjs step-scenes/gear-array.step /tmp/gear-array-reference.cpuprofile --wasm "$PROFILE_LOADER"
npm run perf:cpuprofile -- self /tmp/gear-array-reference.cpuprofile 40
```

Use `under` with a function name from the profile to inspect a particular stage, such as wire
repair or incremental triangulation. Compare the same stage in both readers.

## Measure in headless Chrome

Start the bench server with `npm run bench:browser` on port 8091. In a second terminal,
copy the modules of each source tree with `npm run bench:copy -- <name> --source <root>`.
The following examples use copies named `base` and `cand`.

```bash
npm run bench:headless -- bench 'engines=base,cand,wasm&models=step-scenes/gear-array.step,step-scenes/flange.step&rounds=5&warm=1&runs=2'
```

```bash
npm run bench:headless -- profile 'engine=cand&models=step-scenes/gear-array.step&warm=2&runs=3' /tmp/gear-array-chrome.cpuprofile
```

```bash
npm run bench:headless -- cold 'engines=cand,wasm&models=step-scenes/box.step,step-scenes/flange.step&rounds=5'
```

The [browser benchmark guide](browser-benchmarking.md) explains how to measure startup
and [check results](browser-benchmarking.md#check-the-measured-modules) for the same inputs.

### How the runs work

- Each run starts a private `--headless=new` Chrome with a temporary profile, drives the page over CDP and deletes the profile afterwards.
- Headless pages report themselves as visible, so they are not throttled. A hidden tab in a real browser is 6–15× slower.
- `profile` records the whole page with the precise CDP sampler.
- `cold` uses a fresh worker for each measurement. It times engine loading, the first import and an immediate second import in that worker.

### Environment variables

- `CHROME_PATH` selects the Chrome binary.
- `CHROME_ARGS` adds flags, for example `--js-flags=--max-semi-space-size=1`.
- `BENCH_ORIGIN` changes the server.

### Reading the numbers

- Medians of 4–6 rounds vary by about ±3% between runs. Treat smaller differences as noise.
- Repeat a comparison when an agent or digest run was using the CPU at the same time.

## Work copies

[`tools/perf/work-copy.sh`](../tools/perf/work-copy.sh) copies `src/`, `test/`, `tools/` and
`package.json` into an experiment directory. It links the shared build directory, dependencies,
documentation and formatting settings to the checkout. If the [comparison builds](source-layout.md#comparison-builds)
directory exists, the script links it as `reference-builds/` in a new copy. To select a different
directory, set `CAD_REFERENCE_ROOT` to its absolute path.

Use dedicated destinations because the script synchronizes the copied directories, including
deletions. Put `--freeze` before the two paths to make the baseline's source, test and tool files
read-only.

```bash
sh tools/perf/work-copy.sh --freeze . /tmp/work/base
sh tools/perf/work-copy.sh /tmp/work/base /tmp/work/candidate
```

Compare the two copies from `/tmp/work`. The diff command returns status 1 when files differ.

```bash
diff -ruN base/src candidate/src > candidate-src.patch
diff -ruN base/test/src candidate/test/src > candidate-tests.patch
```

Apply one patch at a time in a separate integration copy with `patch -p1`. Review removed files
and check for empty files left behind by the patch utility. Run the tests, digest comparison and
Chrome measurements there. Bring the reviewed changes back into the checkout without overwriting
unrelated local edits. Leave all files in `test/testfiles/` unchanged.

## Parallel optimization rounds

The 0.0.73–0.0.76 rounds used the following process with one work copy and one area of `src` per contributor.

1. **Profile the work.** Run `bench:headless profile` on the heavy models and inspect phase entry points with `under` and `callers`. Compare call counts and time in each stage with the WebAssembly profile to identify repeated operations.
2. **Divide the work by module.** Review the [coding conventions](../AGENTS.md#coding-style-and-naming-conventions) and previous experiments in the plan documents. For each change, explain why the result remains identical and record the patch paths, allocation measurements before and after, paired Chrome medians, digest output and new tests. Name tests for the behavior they check.
3. **Integrate one patch at a time.** Run each patch's tests in the integration copy, require `differing 0` across the full digest set and compare headless Chrome timings with the previous integration copy. If Chrome slows down despite a better CPU profile, split the patch and measure each group separately to identify which changes affect JIT compilation.
4. **Verify the checkout.** Apply accepted changes and run the suite with `CAD_TEST_CONCURRENCY=4 npm test`. Record the results in the plan document, including measurements for any proposals that were rejected or could not be verified.
