// Analyzes V8 `.cpuprofile` files written by Node (`tools/perf/node-profile.mjs`) or by headless Chrome
// (`tools/browser-bench/headless.mjs profile`). Both use the DevTools Profiler format: a node tree,
// one sampled leaf node id per sample and the time delta before each sample in microseconds.
//
// Usage:
//   node tools/perf/cpuprofile.mjs self <profile> [top=40]                   self ms per function, builtins in [brackets]
//   node tools/perf/cpuprofile.mjs inclusive <profile> [top=60] [filter]     inclusive share, counted once per sample
//   node tools/perf/cpuprofile.mjs under <profile> <ancestor> [top=40] [excluded]  inclusive share below one function
//   node tools/perf/cpuprofile.mjs callers <profile> <name,name,...> [top=15]  time inside these functions by outside caller
//   node tools/perf/cpuprofile.mjs diff <base> <candidate> [top=30]          self ms change per function
//   node tools/perf/cpuprofile.mjs locate <profile> <bundle-dir> [top=20] [name]  self ms per bundle location with source text
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * @typedef {object} ProfileCallFrame
 * @property {string} functionName Function name, empty for anonymous functions.
 * @property {string} url Script URL, empty for builtins, GC and VM states.
 * @property {number} lineNumber Zero-based line.
 * @property {number} columnNumber Zero-based column.
 */

/**
 * @typedef {object} ProfileNode
 * @property {number} id Node id referenced by samples and children.
 * @property {ProfileCallFrame} callFrame Function of this node.
 * @property {number[]} [children] Child node ids.
 */

/**
 * @typedef {object} CpuProfile
 * @property {ProfileNode[]} nodes Call tree nodes.
 * @property {number[]} samples Leaf node id per sample.
 * @property {number[]} timeDeltas Microseconds elapsed before each sample.
 */

/** Indexed view of one CPU profile with sample weights in milliseconds. */
export class CpuProfileView {
    /** @type {Map<number, ProfileNode>} */
    #nodes = new Map()
    /** @type {Map<number, number>} */
    #parents = new Map()
    /** @type {CpuProfile} */
    #profile

    /**
     * Indexes the node tree of a parsed profile.
     * @param {CpuProfile} profile Parsed `.cpuprofile` content; not modified.
     */
    constructor(profile) {
        this.#profile = profile
        for (const node of profile.nodes) {
            this.#nodes.set(node.id, node)
            for (const child of node.children ?? []) {
                this.#parents.set(child, node.id)
            }
        }
    }

    /**
     * Reads and indexes a profile file.
     * @param {string} file Path of a `.cpuprofile` JSON file.
     * @returns {CpuProfileView} Indexed profile.
     */
    static load(file) {
        return new CpuProfileView(JSON.parse(readFileSync(file, 'utf8')))
    }

    /**
     * Formats a function label. Script functions show their source file below `src/` or the bundle
     * directory; builtins, GC and VM states are bracketed because they have no script URL. Minified
     * bench bundles put every function on line 1, so their labels add the column to keep same-named
     * functions apart; `locate` maps a column back to source text.
     * @param {ProfileCallFrame} frame Call frame to label.
     * @param {boolean} [withLocation=true] Whether script functions include file and line.
     * @returns {string} Stable aggregation key.
     */
    static label(frame, withLocation = true) {
        const name = frame.functionName || '(anon)'
        if (!frame.url) {
            return `[${frame.functionName || 'runtime'}]`
        }
        if (!withLocation) {
            return name
        }
        const bundle = /\/build\/browser-bench\//.test(frame.url)
        const file = frame.url.replace(/.*\/src\//, '').replace(/.*\/build\/browser-bench\/[^/]+\//, '')
        return `${name} ${file}:${frame.lineNumber + 1}${bundle ? `:${frame.columnNumber}` : ''}`
    }

    /**
     * Visits every sample that is not idle with its leaf node id and weight.
     * @param {(leafId: number, milliseconds: number) => void} visit Called once per busy sample.
     * @returns {number} Total busy milliseconds.
     */
    forEachBusySample(visit) {
        const { samples, timeDeltas } = this.#profile
        let total = 0
        for (let index = 0; index < samples.length; index += 1) {
            if (this.#nodes.get(samples[index]).callFrame.functionName === '(idle)') {
                continue
            }
            // The delta before the next sample is the time attributed to this one, as DevTools does.
            const milliseconds = (timeDeltas[index + 1] ?? 0) / 1000
            total += milliseconds
            visit(samples[index], milliseconds)
        }
        return total
    }

    /**
     * Returns a node by id.
     * @param {number} id Node id.
     * @returns {ProfileNode} The node.
     */
    node(id) {
        return this.#nodes.get(id)
    }

    /**
     * Returns the parent id of a node.
     * @param {number} id Node id.
     * @returns {number|undefined} Parent id, or undefined at the root.
     */
    parent(id) {
        return this.#parents.get(id)
    }

    /**
     * Sums self time per function.
     * @param {boolean} [withLocation=true] Whether to separate same-named functions by location.
     * @returns {{total: number, rows: Map<string, number>}} Busy milliseconds and self milliseconds per label.
     */
    selfTimes(withLocation = true) {
        const rows = new Map()
        const total = this.forEachBusySample((leaf, milliseconds) => {
            const key = CpuProfileView.label(this.node(leaf).callFrame, withLocation)
            rows.set(key, (rows.get(key) ?? 0) + milliseconds)
        })
        return { total, rows }
    }

    /**
     * Sums inclusive time per script function, counting a function once per sample even when recursive.
     * @param {((stack: ProfileNode[]) => boolean)|null} [accept=null] Optional sample filter on the leaf-to-root stack.
     * @param {((frame: ProfileCallFrame) => boolean)|null} [skip=null] Frames to leave out of the stack walk.
     * @returns {{total: number, rows: Map<string, number>}} Busy milliseconds of accepted samples and inclusive milliseconds per label.
     */
    inclusiveTimes(accept = null, skip = null) {
        const rows = new Map()
        let accepted = 0
        this.forEachBusySample((leaf, milliseconds) => {
            const stack = []
            for (let id = leaf; id !== undefined; id = this.parent(id)) {
                stack.push(this.node(id))
            }
            if (accept && !accept(stack)) {
                return
            }
            accepted += milliseconds
            const seen = new Set()
            for (const node of stack) {
                if (!node.callFrame.url || (skip && skip(node.callFrame))) {
                    continue
                }
                const key = CpuProfileView.label(node.callFrame)
                if (!seen.has(key)) {
                    seen.add(key)
                    rows.set(key, (rows.get(key) ?? 0) + milliseconds)
                }
            }
        })
        return { total: accepted, rows }
    }

    /**
     * Attributes time spent inside a set of functions to the first script caller outside the set.
     * @param {Set<string>} names Function names forming the inside set.
     * @returns {{busy: number, inside: number, rows: Map<string, number>}} Busy and inside milliseconds and inside milliseconds per caller.
     */
    callerTimes(names) {
        const rows = new Map()
        let inside = 0
        const busy = this.forEachBusySample((leaf, milliseconds) => {
            let outermost = null
            for (let id = leaf; id !== undefined; id = this.parent(id)) {
                if (names.has(this.node(id).callFrame.functionName)) {
                    outermost = id
                }
            }
            if (outermost === null) {
                return
            }
            inside += milliseconds
            let caller = this.parent(outermost)
            while (caller !== undefined && (!this.node(caller).callFrame.url || names.has(this.node(caller).callFrame.functionName))) {
                caller = this.parent(caller)
            }
            const key = caller === undefined ? '(root)' : CpuProfileView.label(this.node(caller).callFrame)
            rows.set(key, (rows.get(key) ?? 0) + milliseconds)
        })
        return { busy, inside, rows }
    }

    /**
     * Sums self time per exact source location of script functions, for minified bundles whose
     * functions all sit on line 1.
     * @param {string} [name=''] Function name to restrict to, or empty for all.
     * @returns {Map<string, {frame: ProfileCallFrame, milliseconds: number}>} Self milliseconds per location key.
     */
    locationTimes(name = '') {
        const rows = new Map()
        this.forEachBusySample((leaf, milliseconds) => {
            const frame = this.node(leaf).callFrame
            if (!frame.url || (name && (frame.functionName || '(anon)') !== name)) {
                return
            }
            const key = `${frame.url}|${frame.lineNumber}|${frame.columnNumber}`
            const row = rows.get(key) ?? { frame, milliseconds: 0 }
            row.milliseconds += milliseconds
            rows.set(key, row)
        })
        return rows
    }
}

/**
 * Returns map entries sorted by descending value.
 * @param {Map<string, number>} rows Values per label.
 * @param {number} top Maximum number of entries.
 * @returns {[string, number][]} Largest entries first.
 */
function largest(rows, top) {
    return [...rows].sort((left, right) => right[1] - left[1]).slice(0, top)
}

/**
 * Formats milliseconds and their share of a total.
 * @param {number} milliseconds Time of one row.
 * @param {number} total Reference time for the percentage.
 * @returns {string} Right-aligned columns.
 */
function columns(milliseconds, total) {
    return `${milliseconds.toFixed(1).padStart(9)} ms ${((100 * milliseconds) / total).toFixed(1).padStart(5)}%`
}

/**
 * Runs one command-line analysis and prints the report.
 * @param {string[]} argv Command and its arguments.
 * @returns {void}
 * @throws {Error} For an unknown command.
 */
export function runCpuProfileCommand(argv) {
    const [command, file, ...rest] = argv
    if (command === 'self') {
        const { total, rows } = CpuProfileView.load(file).selfTimes()
        console.log(`busy ${total.toFixed(0)} ms`)
        for (const [key, value] of largest(rows, Number(rest[0] ?? 40))) {
            console.log(`${columns(value, total)} ${key}`)
        }
    } else if (command === 'inclusive') {
        const filter = rest[1] ?? ''
        const { total, rows } = CpuProfileView.load(file).inclusiveTimes()
        console.log(`busy ${total.toFixed(0)} ms`)
        const filtered = new Map([...rows].filter(([key]) => key.includes(filter)))
        for (const [key, value] of largest(filtered, Number(rest[0] ?? 60))) {
            console.log(`${columns(value, total)} ${key}`)
        }
    } else if (command === 'under') {
        const [ancestor, topText, excluded] = rest
        const view = CpuProfileView.load(file)
        const busy = view.selfTimes().total
        /**
         * Tells whether a function name occurs on a stack.
         * @param {ProfileNode[]} stack Leaf-to-root stack.
         * @param {string} name Function name.
         * @returns {boolean} Whether a frame has that name.
         */
        const hasName = (stack, name) => stack.some((node) => node.callFrame.functionName === name)
        const { total, rows } = view.inclusiveTimes((stack) => hasName(stack, ancestor) && !(excluded && hasName(stack, excluded)))
        console.log(`below ${ancestor}${excluded ? ` without ${excluded}` : ''}: ${columns(total, busy)} of busy ${busy.toFixed(0)} ms`)
        for (const [key, value] of largest(rows, Number(topText ?? 40))) {
            console.log(`${columns(value, busy)} ${key}`)
        }
    } else if (command === 'callers') {
        const { busy, inside, rows } = CpuProfileView.load(file).callerTimes(new Set(rest[0].split(',')))
        console.log(`inside ${columns(inside, busy)} of busy ${busy.toFixed(0)} ms`)
        for (const [key, value] of largest(rows, Number(rest[1] ?? 15))) {
            console.log(`${columns(value, busy)} ${key}`)
        }
    } else if (command === 'diff') {
        const base = CpuProfileView.load(file).selfTimes()
        const candidate = CpuProfileView.load(rest[0]).selfTimes()
        console.log(`busy base ${base.total.toFixed(0)} ms, candidate ${candidate.total.toFixed(0)} ms`)
        const keys = new Set([...base.rows.keys(), ...candidate.rows.keys()])
        const rows = [...keys].map((key) => [key, base.rows.get(key) ?? 0, candidate.rows.get(key) ?? 0])
        rows.sort((left, right) => Math.abs(right[2] - right[1]) - Math.abs(left[2] - left[1]))
        console.log('   change      base candidate')
        for (const [key, before, after] of rows.slice(0, Number(rest[1] ?? 30))) {
            console.log(
                `${(after - before).toFixed(1).padStart(8)} ${before.toFixed(1).padStart(9)} ${after.toFixed(1).padStart(9)}  ${key}`
            )
        }
    } else if (command === 'locate') {
        const [bundleDirectory, topText, name] = rest
        const sources = new Map()
        const rows = [
            ...CpuProfileView.load(file)
                .locationTimes(name ?? '')
                .values()
        ]
        rows.sort((left, right) => right.milliseconds - left.milliseconds)
        for (const { frame, milliseconds } of rows.slice(0, Number(topText ?? 20))) {
            const relative = frame.url.replace(/.*\/build\/browser-bench\/[^/]+\//, '')
            if (!sources.has(relative)) {
                try {
                    sources.set(relative, readFileSync(path.join(bundleDirectory, relative), 'utf8').split('\n'))
                } catch {
                    sources.set(relative, [])
                }
            }
            const line = sources.get(relative)[frame.lineNumber] ?? ''
            const snippet = line.slice(frame.columnNumber, frame.columnNumber + 90).replace(/\s+/g, ' ')
            console.log(
                `${milliseconds.toFixed(1).padStart(8)} ms ${frame.functionName || '(anon)'} ${relative}:${frame.lineNumber + 1}:${frame.columnNumber}  ${snippet}`
            )
        }
    } else {
        throw new Error(`Unknown command "${command}". Use self, inclusive, under, callers, diff or locate.`)
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    runCpuProfileCommand(process.argv.slice(2))
}
