import { bundleModuleUrl, median, parseEngine, resolveRequestedModels, splitList, VisibilityLog } from './models.mjs'

// Paired browser benchmark of STEP import engines.
// Query: ?engines=dist,wasm,<bundle>,<bundle>:parallelN&folders=a,b&models=folder/file&rounds=3&warm=2&runs=3&params=<json>
// Every round starts one fresh worker per engine; engine order alternates between rounds so
// thermal drift and background load hit all engines alike. The table shows medians over rounds.
// A hidden page is throttled by the browser, so the output and window.benchResult flag a run during
// which the page was hidden at any time.

const query = new URLSearchParams(location.search)
const engines = splitList(query.get('engines') ?? 'dist,wasm')
const rounds = positiveInteger(query.get('rounds'), 3)
const warm = positiveInteger(query.get('warm'), 2, 0)
const runs = positiveInteger(query.get('runs'), 3)
const out = document.getElementById('out')
const visibility = new VisibilityLog(document)

/**
 * Parses a non-negative integer query value.
 *
 * @param {string|null} value Raw query value.
 * @param {number} fallback Value used when the parameter is absent or invalid.
 * @param {number} [minimum=1] Smallest accepted value.
 * @returns {number} Parsed integer, or `fallback`.
 */
function positiveInteger(value, fallback, minimum = 1) {
    const parsed = Number(value)
    return value !== null && Number.isInteger(parsed) && parsed >= minimum && parsed <= 1000 ? parsed : fallback
}

/**
 * Parses the optional `params` query value passed to every `ReadStepFile()` call.
 *
 * @param {string|null} value JSON object text, or `null` for default parameters.
 * @returns {object|null} Import parameters.
 * @throws {Error} When the value is not a JSON object.
 */
function parseImportParams(value) {
    if (value === null || value === '') {
        return null
    }
    const parsed = JSON.parse(value)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('params must be a JSON object.')
    }
    return parsed
}

/**
 * Runs one engine over all models in a fresh worker.
 *
 * @param {string} engine Engine item from the query, optionally with a `:parallelN` suffix.
 * @param {{name: string, url: string}[]} models Models to import.
 * @param {object|null} params Import parameters.
 * @returns {Promise<Record<string, number>>} Median milliseconds per model name. Rejects with an error
 * that names the engine when an import fails, a parallel engine loses a mesh worker, or the worker crashes.
 */
function runEngine(engine, models, params) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./bench-worker.js', import.meta.url))
        worker.onmessage = (event) => {
            worker.terminate()
            if (event.data.ok) {
                resolve(event.data.result)
            } else {
                reject(new Error(`Engine ${engine}: ${event.data.error}`))
            }
        }
        worker.onerror = (event) => {
            worker.terminate()
            reject(new Error(`Engine ${engine}: ${event.message}`))
        }
        const spec = parseEngine(engine)
        const moduleUrl = spec.engine === 'wasm' ? undefined : bundleModuleUrl(spec.engine)
        worker.postMessage({ engine: spec.engine, moduleUrl, params, options: spec.options, models, warm, runs })
    })
}

/**
 * Formats the median table for the current samples.
 *
 * @param {string} status First output line.
 * @param {{name: string}[]} models Models in display order.
 * @param {Map<string, Map<string, number[]>>} samples Samples by engine and model name.
 * @returns {string} Plain-text table, followed by a warning line when the page was hidden while measuring.
 * `window.benchResult` receives the same medians as data, plus `hiddenWhileMeasuring`.
 */
function formatTable(status, models, samples) {
    const lines = [status, ['model', ...engines].join('\t')]
    const totals = new Map(engines.map((engine) => [engine, 0]))
    const medians = {}
    for (const model of models) {
        const cells = engines.map((engine) => {
            const value = median(samples.get(engine).get(model.name) ?? [])
            totals.set(engine, totals.get(engine) + value)
            ;(medians[engine] ??= {})[model.name] = value
            return value.toFixed(1)
        })
        lines.push([model.name, ...cells].join('\t'))
    }
    lines.push(['TOTAL', ...engines.map((engine) => totals.get(engine).toFixed(1))].join('\t'))
    if (visibility.wasHidden) {
        lines.push(visibility.warning)
    }
    window.benchResult = { status, medians, totals: Object.fromEntries(totals), hiddenWhileMeasuring: visibility.wasHidden }
    return lines.join('\n')
}

try {
    const params = parseImportParams(query.get('params'))
    const models = await resolveRequestedModels(query)
    if (models.length === 0 || engines.length === 0) {
        throw new Error('Pass at least one engine and one folder or model, e.g. ?engines=dist,wasm&models=step-scenes/gear-array.step')
    }
    const samples = new Map(engines.map((engine) => [engine, new Map()]))
    for (let round = 0; round < rounds; round += 1) {
        const order = round % 2 === 0 ? engines : [...engines].reverse()
        for (const engine of order) {
            out.textContent = formatTable(`running round ${round + 1}/${rounds}: ${engine}`, models, samples)
            const result = await runEngine(engine, models, params)
            for (const [name, value] of Object.entries(result)) {
                const values = samples.get(engine).get(name) ?? []
                values.push(value)
                samples.get(engine).set(name, values)
            }
        }
    }
    out.textContent = formatTable('DONE', models, samples)
} catch (error) {
    out.textContent = `ERROR ${error?.stack ?? error}`
    window.benchResult = { status: 'ERROR', error: String(error?.stack ?? error) }
}
