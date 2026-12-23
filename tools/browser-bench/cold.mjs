import { engineModuleUrl, median, resolveRequestedModels, splitList, VisibilityLog } from './models.mjs'

// Cold-start benchmark: engine load plus the first import in a fresh worker, per engine and model.
// Query: ?engines=src,wasm,<copy>&folders=a,b&models=folder/file&rounds=5
// bench.html excludes engine loading from its timings; this page reports `load`, `first`,
// `load+first` (what a page pays for its first model) and `second` (same worker, now warm).
// Engine order alternates between rounds. The server sends `Cache-Control: no-store` by default, so every
// worker downloads and compiles the engine like the first visit of a page. Start it with `--cache` to let the
// browser keep the files and their compiled code, as on every later visit.

const query = new URLSearchParams(location.search)
const out = document.getElementById('out')
const visibility = new VisibilityLog(document)

/**
 * Parses a positive integer query value.
 *
 * @param {string|null} value Raw query value.
 * @param {number} fallback Value used when absent or invalid.
 * @returns {number} Parsed integer between 1 and 1000, or `fallback`.
 */
function rounds(value, fallback) {
    const parsed = Number(value)
    return value !== null && Number.isInteger(parsed) && parsed >= 1 && parsed <= 1000 ? parsed : fallback
}

/**
 * Runs one cold measurement in a new worker.
 *
 * @param {string} engine `wasm`, `src` or the name of a source copy.
 * @param {{name: string, url: string}} model Model to import.
 * @returns {Promise<{load: number, first: number, second: number}>} Times in milliseconds.
 */
function measure(engine, model) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./cold-worker.js', import.meta.url))
        worker.onmessage = (event) => {
            worker.terminate()
            if (event.data.ok) {
                resolve(event.data)
            } else {
                reject(new Error(`Engine ${engine}: ${event.data.error}`))
            }
        }
        worker.onerror = (event) => {
            worker.terminate()
            reject(new Error(`Engine ${engine}: ${event.message}`))
        }
        worker.postMessage({ engine, moduleUrl: engine === 'wasm' ? null : engineModuleUrl(engine), modelUrl: model.url })
    })
}

/**
 * Runs all rounds and prints the medians per model and engine.
 *
 * @returns {Promise<void>} Resolves after the table or an error is shown.
 */
async function main() {
    try {
        const engines = splitList(query.get('engines') ?? 'src,wasm')
        const roundCount = rounds(query.get('rounds'), 5)
        const models = await resolveRequestedModels(query)
        /** @type {Map<string, {load: number[], first: number[], second: number[]}>} */
        const samples = new Map()
        for (let round = 0; round < roundCount; round += 1) {
            const order = round % 2 ? [...engines].reverse() : engines
            for (const engine of order) {
                for (const model of models) {
                    out.textContent = `running round ${round + 1}/${roundCount}: ${engine} ${model.name}`
                    const result = await measure(engine, model)
                    const key = `${model.name}|${engine}`
                    if (!samples.has(key)) {
                        samples.set(key, { load: [], first: [], second: [] })
                    }
                    const entry = samples.get(key)
                    entry.load.push(result.load)
                    entry.first.push(result.first)
                    entry.second.push(result.second)
                }
            }
        }
        const lines = ['DONE', ['model', 'engine', 'load', 'first', 'load+first', 'second'].join('\t')]
        for (const model of models) {
            for (const engine of engines) {
                const entry = samples.get(`${model.name}|${engine}`)
                const loadAndFirst = entry.load.map((load, index) => load + entry.first[index])
                const row = [median(entry.load), median(entry.first), median(loadAndFirst), median(entry.second)].map((value) =>
                    value.toFixed(1)
                )
                lines.push([model.name, engine, ...row].join('\t'))
            }
        }
        lines.push('TOTAL')
        if (visibility.wasHidden) {
            lines.push(visibility.warning)
        }
        out.textContent = lines.join('\n')
    } catch (error) {
        out.textContent = `ERROR ${error?.stack ?? error}`
    }
}

await main()
