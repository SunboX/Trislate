// Shared browser-side helpers for the benchmark and profile pages.

const COPY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/**
 * Resolves gallery models named by `folders=a,b` and `models=folder/file,...` query parameters.
 *
 * Paths and folder keys come from the generated scene list in `test/testfiles/models-manifest.json`.
 *
 * @param {URLSearchParams} params Page query parameters.
 * @returns {Promise<{name: string, url: string}[]>} Models in request order.
 * @throws {Error} When a folder or model is not listed in the manifest.
 */
export async function resolveRequestedModels(params) {
    const manifestUrl = new URL('/test/testfiles/models-manifest.json', location.href)
    const manifest = await (await fetch(manifestUrl)).json()
    const base = new URL('/test/testfiles/', location.href)
    const models = []
    for (const folder of splitList(params.get('folders'))) {
        const entry = manifest.modelFolders?.[folder]
        if (!entry) {
            throw new Error(`Unknown gallery folder "${folder}".`)
        }
        for (const model of entry.models) {
            models.push({ name: `${folder}/${model.fileName}`, url: new URL(model.path ?? `./${folder}/${model.fileName}`, base).href })
        }
    }
    for (const name of splitList(params.get('models'))) {
        const [folder, fileName] = name.split('/')
        const model = manifest.modelFolders?.[folder]?.models.find((candidate) => candidate.fileName === fileName)
        if (!model) {
            throw new Error(`Unknown gallery model "${name}".`)
        }
        models.push({ name, url: new URL(model.path ?? `./${folder}/${fileName}`, base).href })
    }
    return models
}

/**
 * Returns the URL of the public entry module of a JavaScript engine.
 *
 * `src` is the importer of this checkout. Any other valid name refers to the modules that
 * `npm run bench:copy -- <name> --source <dir>` copied to `build/browser-bench/<name>/src/`.
 *
 * @param {string} name `src` or the name of a source copy.
 * @returns {string} Absolute URL of the engine's `index.mjs`.
 * @throws {Error} When the name is not a safe directory name.
 */
export function engineModuleUrl(name) {
    if (name === 'src') {
        return new URL('/src/index.mjs', location.href).href
    }
    if (!COPY_NAME.test(name) || name === 'wasm') {
        throw new Error(`Invalid engine name "${name}".`)
    }
    return new URL(`/build/browser-bench/${name}/src/index.mjs`, location.href).href
}

/**
 * Splits one `engines` item into the engine to load and the import options to use with it.
 *
 * `<engine>:parallelN` imports through the mesh workers of that source tree with
 * `parallelMesh: { workerCount: N, maxWorkerCount: N }`; a plain name keeps the serial two-argument
 * call. The importer caps the pool at four workers unless `maxWorkerCount` says otherwise, so both
 * values are passed to make N the number of lanes requested. The WASM engine has no such option.
 *
 * @param {string} token Engine item, e.g. `wasm`, `src` or `base:parallel4`.
 * @returns {{engine: string, options: {parallelMesh: {workerCount: number, maxWorkerCount: number}}|null}}
 * Engine name without the suffix, and the third `ReadStepFile()` argument or `null` for none.
 * @throws {Error} When the suffix is malformed, the worker count is outside 1-64, or the engine is `wasm`.
 */
export function parseEngine(token) {
    const separator = token.indexOf(':')
    if (separator < 0) {
        return { engine: token, options: null }
    }
    const engine = token.slice(0, separator)
    const match = /^parallel([1-9][0-9]?)$/.exec(token.slice(separator + 1))
    const workerCount = match ? Number(match[1]) : 0
    if (engine === 'wasm' || workerCount < 1 || workerCount > 64) {
        throw new Error(`Invalid engine "${token}". Use <engine>:parallelN with N from 1 to 64.`)
    }
    return { engine, options: { parallelMesh: { workerCount, maxWorkerCount: workerCount } } }
}

/**
 * Splits a comma-separated query value and drops empty items.
 *
 * @param {string|null} value Raw query value.
 * @returns {string[]} Non-empty items.
 */
export function splitList(value) {
    return (value ?? '').split(',').filter(Boolean)
}

/**
 * Computes the median of a sample list.
 *
 * @param {number[]} values Samples.
 * @returns {number} Median, or `NaN` for an empty list.
 */
export function median(values) {
    if (values.length === 0) {
        return NaN
    }
    const sorted = [...values].sort((first, second) => first - second)
    const middle = sorted.length >> 1
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/**
 * Rejects an import that did not produce a model, so a failed import is never reported as a fast one.
 *
 * @param {unknown} result Value returned by `ReadStepFile()`.
 * @param {string} modelName Model label used in the error message.
 * @returns {void}
 * @throws {Error} When the importer reports failure or returns no meshes.
 */
export function requireImportedModel(result, modelName) {
    const meshCount = Array.isArray(result?.meshes) ? result.meshes.length : 0
    if (result?.success !== true || meshCount === 0) {
        throw new Error(`Import of ${modelName} failed (success=${String(result?.success)}, meshes=${meshCount}).`)
    }
}

/**
 * Records whether a page was hidden at any time while a measurement ran.
 *
 * A browser runs a hidden page as a background page. Imports with the same engine then took 6 to 15 times
 * longer in Chrome 156 and 158 (WASM included), so times measured while hidden are not comparable with
 * times measured while visible.
 */
export class VisibilityLog {
    #wasHidden

    /**
     * Starts watching a document. The listener stays registered for the lifetime of the page.
     *
     * @param {{visibilityState: string, addEventListener: (type: 'visibilitychange', listener: () => void) => void}} page
     * Document, or a stand-in with the same two members, whose visibility is observed.
     */
    constructor(page) {
        this.#wasHidden = page.visibilityState !== 'visible'
        page.addEventListener('visibilitychange', () => {
            if (page.visibilityState !== 'visible') {
                this.#wasHidden = true
            }
        })
    }

    /**
     * Whether the page was hidden when watching started or at any time since.
     *
     * @returns {boolean} `true` once the page has been hidden; it never returns to `false`.
     */
    get wasHidden() {
        return this.#wasHidden
    }

    /**
     * Text to print next to the measured times.
     *
     * @returns {string} A one-line warning, or an empty string while the page has always been visible.
     */
    get warning() {
        return this.#wasHidden
            ? 'UNRELIABLE: the page was hidden while measuring; a hidden page is throttled. Keep it visible and rerun.'
            : ''
    }
}

/**
 * Watches the workers an engine constructs during one import, so a parallel engine has to prove that
 * its mesh workers ran.
 *
 * An importer may finish an import on the calling thread when its workers cannot start. That import
 * succeeds, but its time is a serial time and must not be reported under a `:parallelN` label. The
 * watch needs no support from the importer, so copies of older revisions are checked as well.
 */
export class WorkerLaneWatch {
    #attempted = 0
    #failed = 0
    #firstFailure = ''

    /**
     * Derives a Worker constructor that reports every construction and every `error` event to this watch.
     *
     * @param {typeof Worker} WorkerConstructor Constructor to observe, normally the global `Worker`.
     * @returns {typeof Worker} Subclass with the same construction arguments; a constructor exception is
     * counted and rethrown unchanged.
     */
    wrap(WorkerConstructor) {
        const watch = this
        return class WatchedWorker extends WorkerConstructor {
            /**
             * Constructs the worker and starts counting its `error` events.
             *
             * @param {...unknown} parameters Arguments of the observed constructor (script URL and options).
             */
            constructor(...parameters) {
                watch.#attempted += 1
                try {
                    super(...parameters)
                } catch (error) {
                    watch.#recordFailure(error instanceof Error ? error.message : String(error))
                    throw error
                }
                // A worker that cannot start fires `error` on its Worker object. Listeners added here run
                // even when the importer handles the event itself and cancels it.
                this.addEventListener('error', (event) => watch.#recordFailure(typeof event?.message === 'string' ? event.message : ''))
            }
        }
    }

    /**
     * Forgets the previous import. Call it right before each import.
     *
     * @returns {void}
     */
    reset() {
        this.#attempted = 0
        this.#failed = 0
        this.#firstFailure = ''
    }

    /**
     * Rejects an import whose mesh workers did not all run.
     *
     * @param {string} modelName Model label used in the error message.
     * @returns {void}
     * @throws {Error} When no worker construction was attempted since the last reset, or when a
     * constructor threw or a worker fired `error`.
     */
    requireLanes(modelName) {
        if (this.#failed > 0) {
            const detail = this.#firstFailure ? ` (${this.#firstFailure})` : ' (no message: the workers could not start)'
            throw new Error(
                `Parallel import of ${modelName} lost ${this.#failed} of ${this.#attempted} mesh workers${detail}. Its time is not a parallel time.`
            )
        }
        if (this.#attempted === 0) {
            throw new Error(`Parallel import of ${modelName} constructed no mesh worker, so it ran on the calling thread.`)
        }
    }

    /**
     * Counts one failed worker and keeps the first message for the error text.
     *
     * @param {string} message Failure text, or an empty string when the event carried none.
     * @returns {void}
     */
    #recordFailure(message) {
        this.#failed += 1
        if (!this.#firstFailure) {
            this.#firstFailure = message
        }
    }
}
