// Benchmark worker. It stays a classic worker because the Emscripten WASM build is loaded
// from the bench server's /reference/ prefix with importScripts(); the JavaScript modules are loaded with dynamic import().

/** @type {((bytes: Uint8Array) => Promise<unknown>)|null} */
let readStep = null

/**
 * Watch over the mesh workers of a parallel engine; `null` for serial engines.
 *
 * @type {import('./models.mjs').WorkerLaneWatch|null}
 */
let laneWatch = null

/**
 * Loads the requested engine once per worker.
 *
 * @param {string} engine `wasm`, `src` or the name of a source copy.
 * @param {string|undefined} moduleUrl Same-origin URL of the entry module for JavaScript engines.
 * @param {object|null} params Import parameters passed to every `ReadStepFile()` call.
 * @param {object|null} options Runtime options (third `ReadStepFile()` argument) for JavaScript engines, or
 * `null` to keep the two-argument serial call.
 * @returns {Promise<(bytes: Uint8Array) => Promise<unknown>>} Import function for one STEP buffer.
 * @throws {Error} When the module URL is not on this origin.
 */
async function loadEngine(engine, moduleUrl, params, options) {
    if (engine === 'wasm') {
        // Read the CommonJS export of the generated script regardless of its global factory name.
        self.module = { exports: {} }
        self.exports = self.module.exports
        importScripts('/reference/importer.js')
        const reader = await self.module.exports({ locateFile: (fileName) => new URL(`/reference/${fileName}`, self.location.href).href })
        return async (bytes) => reader.ReadStepFile(bytes, params)
    }
    const url = new URL(moduleUrl, self.location.href)
    if (url.origin !== self.location.origin) {
        throw new Error(`Refusing to load engine from ${url.origin}.`)
    }
    if (options?.parallelMesh) {
        // The importer picks up the global Worker when it builds its pool, so the watch has to be in place
        // before the first import. Without a Worker constructor nothing is wrapped and the lane check
        // reports that no mesh worker was constructed.
        const { WorkerLaneWatch } = await import('/tools/browser-bench/models.mjs')
        laneWatch = new WorkerLaneWatch()
        if (typeof self.Worker === 'function') {
            self.Worker = laneWatch.wrap(self.Worker)
        }
    }
    const importer = await import(url.href)
    return options ? async (bytes) => importer.ReadStepFile(bytes, params, options) : async (bytes) => importer.ReadStepFile(bytes, params)
}

/**
 * Imports each model `warm` times untimed and `runs` times timed, then posts the median per model.
 * A fresh `Uint8Array` view is passed every time because importers may treat the input as owned.
 * Every import must report success with at least one mesh, and every import of a parallel engine must
 * have run its mesh workers without losing one; otherwise the worker posts an error.
 *
 * @param {MessageEvent<{engine: string, moduleUrl?: string, params: object|null, options?: object|null, models: {name: string, url: string}[], warm: number, runs: number}>} event
 * Benchmark request from the bench page.
 * @returns {Promise<void>} Resolves after the result or error message has been posted.
 */
self.onmessage = async (event) => {
    const { engine, moduleUrl, params, options, models, warm, runs } = event.data
    try {
        readStep ??= await loadEngine(engine, moduleUrl, params, options ?? null)
        const { requireImportedModel } = await import('/tools/browser-bench/models.mjs')
        /** @type {Record<string, number>} */
        const result = {}
        for (const model of models) {
            const buffer = await (await fetch(model.url)).arrayBuffer()
            for (let index = 0; index < warm; index += 1) {
                laneWatch?.reset()
                requireImportedModel(await readStep(new Uint8Array(buffer)), model.name)
                laneWatch?.requireLanes(model.name)
            }
            const times = []
            for (let index = 0; index < runs; index += 1) {
                const bytes = new Uint8Array(buffer)
                laneWatch?.reset()
                const started = performance.now()
                const imported = await readStep(bytes)
                times.push(performance.now() - started)
                requireImportedModel(imported, model.name)
                laneWatch?.requireLanes(model.name)
            }
            times.sort((first, second) => first - second)
            result[model.name] = times[times.length >> 1]
        }
        self.postMessage({ ok: true, result })
    } catch (error) {
        self.postMessage({ ok: false, error: String(error?.stack ?? error) })
    }
}
