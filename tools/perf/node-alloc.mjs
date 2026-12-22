// Measures how many megabytes one src import allocates, including objects that the scavenger
// already collected, and where. Run it with a small young generation to mimic Chrome:
//
//   node --max-semi-space-size=1 tools/perf/node-alloc.mjs [--src <root with src/>] [--mode self|callers|inclusive]
//        [--top 40] [--params <json>] <model>...
//
// Models are paths relative to test/testfiles or absolute. Each model is imported once untimed, then
// once under V8's sampling heap profiler (4 KB interval, collected objects included).
// Modes: `self` charges bytes to the allocating function; `callers` charges bytes allocated inside
// builtins (slice, Map, getOwnPropertyDescriptor...) to the calling script function as
// "builtin <- caller"; `inclusive` charges every function on the allocation stack once.
// The sampler charges allocations of inlined callees to the outermost optimized function, so confirm
// a site by changing the code and measuring again.
import { readFile } from 'node:fs/promises'
import { Session } from 'node:inspector/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * @typedef {object} HeapSampleNode
 * @property {{functionName: string, url: string, lineNumber: number}} callFrame Allocating function.
 * @property {number} selfSize Sampled bytes allocated directly in this frame.
 * @property {HeapSampleNode[]} children Callee frames.
 */

/**
 * Formats a heap-profile frame as `name file:line`, with the path shortened below `src/`.
 * @param {HeapSampleNode} node Frame to label.
 * @returns {string} Aggregation key.
 */
function siteLabel(node) {
    const frame = node.callFrame
    return `${frame.functionName || '(anon)'} ${frame.url.replace(/.*\/src\//, '')}:${frame.lineNumber + 1}`
}

/**
 * Adds the sampled bytes of a heap profile tree to per-site totals.
 * @param {HeapSampleNode} root Profile head.
 * @param {'self'|'callers'|'inclusive'} mode Attribution mode, see the file header.
 * @param {Map<string, number>} totals Accumulated bytes per site; mutated.
 * @returns {number} Total sampled bytes in the tree.
 */
export function attributeHeapProfile(root, mode, totals) {
    /**
     * Adds bytes to one site total.
     * @param {string} key Site label.
     * @param {number} bytes Sampled bytes.
     * @returns {Map<string, number>} The mutated totals.
     */
    const add = (key, bytes) => totals.set(key, (totals.get(key) ?? 0) + bytes)
    if (mode === 'inclusive') {
        const onPath = new Set()
        /**
         * Returns the bytes below a node and charges them once to each script function on the path.
         * @param {HeapSampleNode} node Current frame.
         * @returns {number} Bytes allocated in the subtree.
         */
        const visit = (node) => {
            const key = node.callFrame.url ? siteLabel(node) : null
            const fresh = key !== null && !onPath.has(key)
            if (fresh) {
                onPath.add(key)
            }
            let bytes = node.selfSize
            for (const child of node.children) {
                bytes += visit(child)
            }
            if (fresh) {
                onPath.delete(key)
                add(key, bytes)
            }
            return bytes
        }
        return visit(root)
    }
    let total = 0
    /**
     * Charges a node's own bytes to itself or, for builtins in callers mode, to the script caller.
     * @param {HeapSampleNode} node Current frame.
     * @param {string} caller Nearest enclosing script function.
     * @returns {void}
     */
    const visit = (node, caller) => {
        total += node.selfSize
        const script = node.callFrame.url !== ''
        const key = script || mode === 'self' ? siteLabel(node) : `${node.callFrame.functionName || '(runtime)'} <- ${caller}`
        if (node.selfSize > 0) {
            add(key, node.selfSize)
        }
        const next = script ? siteLabel(node) : caller
        for (const child of node.children) {
            visit(child, next)
        }
    }
    visit(root, '(root)')
    return total
}

/**
 * Parses `--name value` options and positional model arguments.
 * @param {string[]} argv Command-line arguments.
 * @returns {{options: Record<string, string>, models: string[]}} Parsed options and models.
 */
function parseArguments(argv) {
    const options = { src: repoRoot, mode: 'self', top: '40', params: 'null' }
    const models = []
    for (let index = 0; index < argv.length; index += 1) {
        if (argv[index].startsWith('--')) {
            options[argv[index].slice(2)] = argv[index + 1]
            index += 1
        } else {
            models.push(argv[index])
        }
    }
    return { options, models }
}

/**
 * Imports each model under the heap sampler and prints MB, time and the top sites.
 * @param {string[]} argv Command-line arguments.
 * @returns {Promise<void>} Resolves after printing.
 */
async function main(argv) {
    const { options, models } = parseArguments(argv)
    const { ReadStepFile } = await import(pathToFileURL(path.join(path.resolve(options.src), 'src/index.mjs')).href)
    const params = JSON.parse(options.params)
    const session = new Session()
    session.connect()
    await session.post('HeapProfiler.enable')
    const totals = new Map()
    let grandTotal = 0
    for (const model of models) {
        const file = path.isAbsolute(model) ? model : path.join(repoRoot, 'test/testfiles', model)
        const bytes = await readFile(file)
        await ReadStepFile(bytes, params)
        await session.post('HeapProfiler.startSampling', {
            samplingInterval: 4096,
            includeObjectsCollectedByMajorGC: true,
            includeObjectsCollectedByMinorGC: true
        })
        const started = performance.now()
        await ReadStepFile(bytes, params)
        const milliseconds = performance.now() - started
        const { profile } = await session.post('HeapProfiler.stopSampling')
        const sampled = attributeHeapProfile(profile.head, options.mode, totals)
        grandTotal += sampled
        console.log(
            `${path.basename(file).padEnd(40)} ${(sampled / 1e6).toFixed(1).padStart(8)} MB ${milliseconds.toFixed(0).padStart(7)} ms`
        )
    }
    console.log(`TOTAL ${(grandTotal / 1e6).toFixed(1)} MB`)
    const rows = [...totals].sort((left, right) => right[1] - left[1]).slice(0, Number(options.top))
    for (const [key, value] of rows) {
        console.log(`${(value / 1e6).toFixed(1).padStart(8)} MB ${key}`)
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main(process.argv.slice(2))
}
