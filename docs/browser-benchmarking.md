# Browser benchmarking and Chrome profiling

`tools/browser-bench/` measures STEP import time in Chrome and profiles `src` imports with the
[JS Self-Profiling API](https://wicg.github.io/js-self-profiling/). Chrome and Node can allocate different
amounts of space to young objects. Measure allocation-heavy code in the browser to capture
the cost of garbage collection in the environment where the importer runs.

The server listens on `127.0.0.1` and makes no outbound requests. It serves the checkout
and maps `/reference/` to the released [WebAssembly build](source-layout.md#comparison-builds)
in `reference-builds/dist/` by default. To use another build, set `CAD_REFERENCE_ROOT`
to the directory containing `dist/` before starting the server.

## Start the server

```bash
npm run bench:browser
```

The default port is 8091. Choose another port with `npm run bench:browser -- 8095`. Every response
carries `Document-Policy: js-profiling` (required by `new Profiler()`) and `Cache-Control: no-store`,
so every worker loads and compiles all modules. This corresponds to the first visit of a page.

```bash
npm run bench:browser -- --cache
```

With `--cache` the browser keeps the modules together with their compiled code and asks the server whether they
changed. This corresponds to every later visit. Edited modules are still measured immediately. Name the setting
when you report times because it changes the first import by a factor of three to four.

## Engines and source copies

The benchmark loads the plain modules of a source tree. There is no build step.

| Engine name | Code that runs                                                 |
| ----------- | -------------------------------------------------------------- |
| `wasm`      | released WebAssembly reader via `/reference/importer.js` |
| `src`       | the modules in `src/` of this checkout                            |
| any other   | `build/browser-bench/<name>/src/`, copied by `npm run bench:copy` |

Append `:parallelN` to a JavaScript engine, for example `src:parallel4`, to import with
`parallelMesh: { workerCount: N, maxWorkerCount: N }`. The importer then meshes through its own
`mesh-worker.mjs`, started from inside the benchmark worker, so the browser has to be able to start a
worker from a worker. A plain engine name selects serial import.

A parallel time is reported only when the mesh workers ran. The benchmark worker watches every
worker the importer constructs and stops with `ERROR` when none was constructed, a constructor threw
or a worker fired `error`. Chrome starts nested workers. The browser embedded in a
desktop app tested with Chromium 156 reported `error` about a millisecond after starting each
nested worker, even with an empty script. Through 0.0.73 the importer returned `success: false`
in this case. Since 0.0.74 it finishes the import on the calling thread. The benchmark reports
`ERROR` for this serial fallback to exclude it from parallel timings.

To compare the checkout with an older revision in the same browser session, export that revision and copy its
modules into the git-ignored `build/` directory. The copy contains the unchanged files.

```bash
mkdir -p /tmp/trislate-1.0.0 && git archive v1.0.0 src | tar -x -C /tmp/trislate-1.0.0
```

```bash
npm run bench:copy -- base --source /tmp/trislate-1.0.0
```

Then select `engines=base,src,wasm`.

## Paired import benchmark

```text
http://127.0.0.1:8091/tools/browser-bench/bench.html?engines=base,src,wasm&folders=step-scenes&rounds=3&warm=2&runs=3
```

| Parameter | Meaning                                                                   | Default     |
| --------- | ------------------------------------------------------------------------- | ----------- |
| `engines` | Comma-separated engine names                                              | `src,wasm`  |
| `folders` | Gallery folders from `test/testfiles/models-manifest.json`                |             |
| `models`  | Individual models as `folder/fileName`                                    |             |
| `rounds`  | Fresh worker per engine each round, alternating engine order | 3           |
| `warm`    | Untimed imports per model before timing                                   | 2           |
| `runs`    | Timed imports per model, reported as a median                  | 3           |
| `params`  | JSON object passed to `ReadStepFile()`                                    | `null`      |

The page prints the median over rounds per model and engine, plus totals. `window.benchResult` holds
the same numbers for scripted runs. The benchmark stops with `ERROR` and names the model if an
import fails to report `success: true` with at least one mesh. Avoid concurrent CPU-intensive work
such as test suites or other benchmarks when taking measurements.

Keep the page visible. In Chrome 156 and 158, moving the page to the background increased import
time by a factor of 6 to 15 for both engines. The benchmark and profile pages monitor
`document.visibilityState`. Discard a run if the output ends with `UNRELIABLE` or if either
`window.benchResult.hiddenWhileMeasuring` or `window.benchProfile.hiddenWhileMeasuring` is true.
A window covered by another application can be throttled while still reporting `visible`. If both
engines run much more slowly than usual, repeat the measurement with the window in front.

## Chrome profile

```text
http://127.0.0.1:8091/tools/browser-bench/profile.html?engine=src&folders=step-scenes&warm=1&runs=3
```

The page imports on the main thread and starts a `Profiler` after the warm-up imports.

| Metric | Measurement |
| --- | --- |
| **self** | Time at the top of the stack by function and source file |
| **self by file** | The same time grouped by `src` module |
| **inclusive** | Time with the function anywhere on the stack, counted once per sample |

`interval` requests a sampling interval in milliseconds. Chrome sampled at about 10 ms in these measurements
regardless of the requested interval. `params` works as on the benchmark page. `window.benchProfile.trace`
holds the raw trace for further analysis in DevTools.

### Confirm a hotspot before optimizing it

A self-profiling trace can overstate time spent in small functions. In version 0.0.72, a profile
of a retired nine-model test set attributed 15.4% of self time to B-spline span lookup and
18–22% of inclusive time to its caller, the curve point evaluator. Three direct measurements
gave lower estimates.

- Removing the span hint had little effect on paired timing (994.5 ms against 993.6 ms).
- Running the span search ten times per call added 1.8%, suggesting a cost of about 0.2% per search.
- Accumulating `performance.now()` around the point evaluator gave 286 ms for 539,096 calls, including
  timer overhead. Sampling attributed 3,653 ms to those calls. The timer put the upper bound
  at 5%, while Node attributed 0.8% to the evaluator.

Samples can cluster at frequently called small functions and include time spent elsewhere. Confirm
a candidate by repeating or removing the work in a paired benchmark. Another option is to add
`performance.now()` timers to a source copy and read the `globalThis` counters on the main
thread after profiling. A Node CPU profile with `--max-semi-space-size=1` provides a separate
`(garbage collector)` category.

The profiler groups samples without a JavaScript stack under `(no JS stack: GC, idle or runtime)`.
This category accounted for about 45% of sampled time in the 0.0.71 profile of the same nine models.
It cannot distinguish garbage collection from sampling gaps. To test how allocation changes
affect collection time, run Node with a small young generation.

```bash
node --expose-gc --max-semi-space-size=1 tools/benchmark-step-pipeline.mjs --mode=import <file.step>
```

Confirm a candidate with the DevTools Protocol sampler in `npm run bench:headless -- profile ...`.
Its profiles of version 0.0.76 attributed about 5% of main-thread time to garbage collection.

## Headless runs without a visible window

`tools/browser-bench/headless.mjs` opens the bench, profile or cold-start page in a private
`--headless=new` Chrome. It uses a temporary profile that is deleted afterwards and drives the page
over the DevTools protocol. Headless pages count as visible, so the run is not throttled the way a
hidden tab is (6–15×). The script prints the final page text.

```bash
npm run bench:headless -- bench 'engines=base,src,wasm&models=step-scenes/gear-array.step&rounds=5&warm=1&runs=2'
```

```bash
npm run bench:headless -- profile 'engine=src&models=step-scenes/gear-array.step&warm=2&runs=3' /tmp/gear-array.cpuprofile
```

`profile` records the precise CDP CPU profile (200 µs) for the whole page. Analyze it with
`npm run perf:cpuprofile` ([performance-tooling.md](performance-tooling.md)). `CHROME_PATH`,
`CHROME_ARGS` and `BENCH_ORIGIN` override the binary, add Chrome flags and change the server.

## Measure engine loading and the first import

The paired benchmark excludes engine loading from its timings. To measure the first model on a
page, use `cold.html`. Each measurement runs in a fresh worker, fetches the model bytes before
starting the clock and reports four times per engine and model.

| Column | Measurement |
| --- | --- |
| `load` | Module or WebAssembly fetch, compilation and initialization |
| `first` | The first import |
| `load+first` | The total time for loading and importing |
| `second` | An immediate second import in the same worker |

Without `--cache`, every worker loads and compiles again. With `--cache`, the first rounds fill the
browser cache and the median shows later visits. Chrome stores compiled code after a module has been loaded
twice, so use at least seven rounds.

```text
http://127.0.0.1:8091/tools/browser-bench/cold.html?engines=src,wasm&models=step-scenes/box.step&rounds=5
```

```bash
npm run bench:headless -- cold 'engines=src,wasm&models=step-scenes/box.step,step-scenes/flange.step&rounds=5'
```

Loading time follows the number of modules. In a test with 780 modules on a local server, empty files needed
240 ms and the real modules 266 ms. Removing all comments did not change the time. Combining the modules by subject
[halved the loading time](plans/2026-12-23-module-loading-1.2.0.md).

## Check the measured modules

The timing pages check import success. To compare the actual results, run the
[exact STEP audit](reference-parity-audit.md#strict-and-exact-comparisons) on the same models
and parameters. The audit reads the JavaScript source in the checkout, which is what the engine `src` runs.

```bash
node tools/audit-gallery-reference-parity.mjs --folder step-scenes --exact-result --output /tmp/step-audit.json
```
