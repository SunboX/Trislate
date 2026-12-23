import { loadReader } from '../api/load-reader.mjs'
import { prepareImportResultTransfer } from './import-result-transfer.mjs'

/** @import { ImportWorkerRequest } from './types.mjs' */

// Requests that were posted together with the start of the worker arrive in its first tasks, well within this time.
const PRELOAD_DELAY_MS = 10
const workerScope = globalThis.self ?? globalThis
let queue = Promise.resolve()

/**
 * Reads the file of one request.
 * @param {ImportWorkerRequest} request Format, bytes and settings of the import.
 * @returns {Promise<{result: object, transfer: ArrayBuffer[]}>} Result with binary geometry. An exception becomes a failed import.
 */
async function importFile({ format, buffer, params, options }) {
    try {
        const read = await loadReader(format)
        if (read === null) {
            return { result: { success: false }, transfer: [] }
        }
        return prepareImportResultTransfer(await read(buffer, params ?? null, options ?? null))
    } catch (error) {
        return { result: { success: false, error: error instanceof Error ? error.message : String(error) }, transfer: [] }
    }
}

/**
 * Answers one import request.
 *
 * Requests run one after another. An import that waits for its own mesh workers would otherwise overlap with the next one.
 * @param {MessageEvent<ImportWorkerRequest>} event Worker message.
 * @returns {void}
 */
function handleMessage(event) {
    clearTimeout(preloadTimer)
    const request = event.data ?? {}
    queue = queue.then(async () => {
        const { result, transfer } = await importFile(request)
        workerScope.postMessage({ id: request.id, result }, transfer)
    })
}

/**
 * Loads the STEP reader before the first request.
 *
 * Applications often start their worker before the user has chosen a file. Nearly every module of this reader also serves
 * IGES and BREP files. If loading fails here, the first request tries again and reports the problem in its answer.
 * @returns {Promise<void>} Resolves when the modules are ready or could not be loaded.
 */
async function preloadSolidReader() {
    try {
        await loadReader('step')
    } catch {
        // The request that needs the reader reports the failure.
    }
}

// A request that is already waiting chooses its own reader, so that a VRML file does not load the mesher.
const preloadTimer = setTimeout(preloadSolidReader, PRELOAD_DELAY_MS)
workerScope.addEventListener?.('message', handleMessage)
