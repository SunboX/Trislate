// Cold-start worker for cold.html. Every measurement uses a fresh worker, so the engine is loaded,
// compiled and imported for the first time. It stays a classic worker because the Emscripten WASM
// build is loaded from the bench server's /reference/ prefix with importScripts(); JavaScript modules are loaded with dynamic import().
// The model bytes are fetched before the clock starts. `load` covers module or WASM loading and
// instantiation, `first` the first import, `second` an immediate second import in the same worker.

/**
 * Loads one engine and returns its import function.
 *
 * @param {string} engine `wasm`, `src` or the name of a source copy.
 * @param {string|null} moduleUrl Entry module URL for JavaScript engines.
 * @returns {Promise<(bytes: Uint8Array) => unknown>} Import function returning the public result or a promise of it.
 */
async function loadColdEngine(engine, moduleUrl) {
    if (engine === 'wasm') {
        // Read the CommonJS export of the generated script regardless of its global factory name.
        self.module = { exports: {} }
        self.exports = self.module.exports
        importScripts('/reference/importer.js')
        const reader = await self.module.exports({ locateFile: (fileName) => new URL(`/reference/${fileName}`, self.location.href).href })
        return (bytes) => reader.ReadStepFile(bytes, null)
    }
    const url = new URL(moduleUrl, self.location.href)
    if (url.origin !== self.location.origin) {
        throw new Error(`Refusing to load engine from ${url.origin}.`)
    }
    const importer = await import(url.href)
    return (bytes) => importer.ReadStepFile(bytes, null)
}

/**
 * Measures load, first and second import of one model and posts the times in milliseconds.
 *
 * @param {MessageEvent<{engine: string, moduleUrl: string|null, modelUrl: string}>} event Request from cold.mjs.
 * @returns {Promise<void>} Resolves after the result or error message has been posted.
 */
self.onmessage = async (event) => {
    const { engine, moduleUrl, modelUrl } = event.data
    try {
        const bytes = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer())
        const loadStarted = performance.now()
        const readStep = await loadColdEngine(engine, moduleUrl)
        const firstStarted = performance.now()
        const first = await readStep(new Uint8Array(bytes))
        const secondStarted = performance.now()
        if (!first?.success) {
            throw new Error('import failed')
        }
        await readStep(new Uint8Array(bytes))
        const secondEnded = performance.now()
        self.postMessage({
            ok: true,
            load: firstStarted - loadStarted,
            first: secondStarted - firstStarted,
            second: secondEnded - secondStarted
        })
    } catch (error) {
        self.postMessage({ ok: false, error: String(error?.stack ?? error) })
    }
}
