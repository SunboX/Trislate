import { bundleModuleUrl, resolveRequestedModels, splitList, VisibilityLog } from './models.mjs'

// Chrome JS Self-Profiling of src imports on the main thread.
// Query: ?engine=prof&folders=a,b&models=folder/file&warm=1&runs=3&interval=1&params=<json>
// Needs the `Document-Policy: js-profiling` header that tools/browser-bench/server.mjs sends.
// Build the profiled bundle with `npm run bench:bundle -- prof --plain` so the `// src/...`
// module markers survive and samples can be attributed to source files.

const query = new URLSearchParams(location.search)
const out = document.getElementById('out')
const NO_STACK = '(no JS stack: GC, idle or runtime)'

/**
 * Parses an integer query value within bounds.
 *
 * @param {string|null} value Raw query value.
 * @param {number} fallback Value used when absent or invalid.
 * @param {number} minimum Smallest accepted value.
 * @returns {number} Parsed integer, or `fallback`.
 */
function integerParam(value, fallback, minimum) {
    const parsed = Number(value)
    return value !== null && Number.isInteger(parsed) && parsed >= minimum && parsed <= 1000 ? parsed : fallback
}

/**
 * Builds a lookup from bundle line numbers to the `src/...` module that esbuild emitted there.
 *
 * @param {string} chunkText Text of the bundle's shared `chunk.mjs`.
 * @returns {(line: number) => string|null} Module path for a 1-based line, or `null` without markers.
 */
function moduleLineIndex(chunkText) {
    const starts = []
    const names = []
    chunkText.split('\n').forEach((line, index) => {
        if (line.startsWith('// src/')) {
            starts.push(index + 1)
            names.push(line.slice('// '.length))
        }
    })
    return (line) => {
        let low = 0
        let high = starts.length - 1
        let found = null
        // Binary search for the last marker at or before line.
        while (low <= high) {
            const middle = (low + high) >> 1
            if (starts[middle] <= line) {
                found = names[middle]
                low = middle + 1
            } else {
                high = middle - 1
            }
        }
        return found
    }
}

/**
 * Aggregates a JS Self-Profiling trace into self time, self time per file and inclusive time.
 *
 * Each sample is weighted by the gap to the next sample, so changing `sampleInterval` keeps the
 * totals in milliseconds. Samples without a stack are kept as one bucket: in V8 they are mostly
 * garbage collection when the page is busy importing.
 *
 * @param {{resources: string[], frames: {name?: string, resourceId?: number, line?: number}[], stacks: {frameId: number, parentId?: number}[], samples: {timestamp: number, stackId?: number}[]}} trace
 * Trace returned by `Profiler.stop()`.
 * @param {string} chunkUrl Absolute URL of the profiled bundle's `chunk.mjs`.
 * @param {(line: number) => string|null} moduleAt Line-to-module lookup for `chunkUrl`.
 * @returns {{total: number, self: Map<string, number>, selfByFile: Map<string, number>, inclusive: Map<string, number>}}
 * Sampled milliseconds overall and per bucket.
 */
function aggregateTrace(trace, chunkUrl, moduleAt) {
    const labels = new Map()
    const label = (frameId) => {
        let text = labels.get(frameId)
        if (text === undefined) {
            const frame = trace.frames[frameId]
            const url = frame.resourceId === undefined ? '' : trace.resources[frame.resourceId]
            const line = frame.line ?? 0
            const file = url === chunkUrl ? (moduleAt(line) ?? `chunk.mjs:${line}`) : url.split('/').pop() || '(runtime)'
            text = `${frame.name || '(anonymous)'}\t${file}`
            labels.set(frameId, text)
        }
        return text
    }
    const self = new Map()
    const selfByFile = new Map()
    const inclusive = new Map()
    const add = (map, key, value) => map.set(key, (map.get(key) ?? 0) + value)
    let total = 0
    for (let index = 0; index + 1 < trace.samples.length; index += 1) {
        const sample = trace.samples[index]
        const weight = trace.samples[index + 1].timestamp - sample.timestamp
        total += weight
        if (sample.stackId === undefined) {
            add(self, NO_STACK, weight)
            add(selfByFile, NO_STACK, weight)
            continue
        }
        const top = label(trace.stacks[sample.stackId].frameId)
        add(self, top, weight)
        add(selfByFile, top.split('\t')[1], weight)
        // Count each frame label once per sample so recursion does not inflate inclusive time.
        const seen = new Set()
        for (let stackId = sample.stackId; stackId !== undefined; stackId = trace.stacks[stackId].parentId) {
            const key = label(trace.stacks[stackId].frameId)
            if (!seen.has(key)) {
                seen.add(key)
                add(inclusive, key, weight)
            }
        }
    }
    return { total, self, selfByFile, inclusive }
}

/**
 * Formats the largest buckets of one aggregate.
 *
 * @param {Map<string, number>} buckets Milliseconds per bucket.
 * @param {number} total Sampled milliseconds used for percentages.
 * @param {number} limit Number of rows.
 * @returns {string} Tab-separated rows sorted by descending time.
 */
function formatBuckets(buckets, total, limit) {
    return [...buckets]
        .sort((first, second) => second[1] - first[1])
        .slice(0, limit)
        .map(([key, value]) => `${value.toFixed(0).padStart(8)}ms ${((100 * value) / total).toFixed(1).padStart(5)}%\t${key}`)
        .join('\n')
}

try {
    if (typeof Profiler !== 'function') {
        throw new Error('JS Self-Profiling API unavailable. Use Chrome and open this page through tools/browser-bench/server.mjs.')
    }
    const engine = query.get('engine') ?? 'dist'
    const warm = integerParam(query.get('warm'), 1, 0)
    const runs = integerParam(query.get('runs'), 3, 1)
    const interval = integerParam(query.get('interval'), 1, 1)
    const params = query.get('params') ? JSON.parse(query.get('params')) : null
    const models = await resolveRequestedModels(query)
    if (models.length === 0) {
        throw new Error('Pass at least one folder or model, e.g. ?engine=prof&models=step-scenes/gear-array.step')
    }
    out.textContent = 'loading'
    const moduleUrl = bundleModuleUrl(engine)
    const module = await import(moduleUrl)
    const chunkUrl = new URL('./chunk.mjs', moduleUrl).href
    const moduleAt = moduleLineIndex(await (await fetch(chunkUrl)).text())
    const buffers = []
    for (const model of models) {
        buffers.push({ name: model.name, buffer: await (await fetch(model.url)).arrayBuffer() })
    }
    for (const { name, buffer } of buffers) {
        out.textContent = `warming ${name}`
        for (let index = 0; index < warm; index += 1) {
            await module.ReadStepFile(new Uint8Array(buffer), params)
        }
    }
    out.textContent = 'profiling'
    // A hidden page is throttled, which distorts both the times and the sample distribution.
    const visibility = new VisibilityLog(document)
    const profiler = new Profiler({ sampleInterval: interval, maxBufferSize: 10_000_000 })
    const started = performance.now()
    const times = []
    for (const { name, buffer } of buffers) {
        const modelTimes = []
        for (let index = 0; index < runs; index += 1) {
            const runStarted = performance.now()
            await module.ReadStepFile(new Uint8Array(buffer), params)
            modelTimes.push(performance.now() - runStarted)
        }
        times.push(`${name}\t${modelTimes.map((value) => value.toFixed(0)).join(',')}`)
    }
    const elapsed = performance.now() - started
    const trace = await profiler.stop()
    const { total, self, selfByFile, inclusive } = aggregateTrace(trace, chunkUrl, moduleAt)
    const sections = [
        `DONE elapsed=${elapsed.toFixed(0)}ms sampled=${total.toFixed(0)}ms engine=${engine} models=${splitList(query.get('models')).length || models.length}`,
        times.join('\n'),
        ...(visibility.wasHidden ? [visibility.warning] : []),
        '--- self',
        formatBuckets(self, total, 60),
        '--- self by file',
        formatBuckets(selfByFile, total, 40),
        '--- inclusive',
        formatBuckets(inclusive, total, 150)
    ]
    window.benchProfile = { trace, total, self, selfByFile, inclusive, hiddenWhileMeasuring: visibility.wasHidden }
    out.textContent = sections.join('\n')
} catch (error) {
    out.textContent = `ERROR ${error?.stack ?? error}`
}
