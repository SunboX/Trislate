import { loadReader } from '../api/load-reader.mjs'
import { prepareImportResultTransfer } from './import-result-transfer.mjs'

/** @import { ImportWorkerRequest } from './types.mjs' */

// Requests that were posted together with the start of the worker arrive in its first tasks, well within this time.
const PRELOAD_DELAY_MS = 10
// Shortest time between two progress messages. Twenty per second look like a steady movement, more would only keep the page busy.
const PROGRESS_INTERVAL_MS = 50
const workerScope = globalThis.self ?? globalThis
/** @type {ImportWorkerRequest[]} */
const waiting = []
let isAnswering = false

/**
 * Raises the `error` event of the worker, because the browser could not load a module.
 *
 * Some browsers, such as Chrome 153, never request this module again in the same worker, so the application has to start a
 * new one. It hears about the failure even when no file is waiting. The event cannot say which file it belongs to, so none
 * of the waiting files gets an answer.
 * @param {unknown} error Reason for the failure.
 * @returns {void}
 */
function raiseError(error) {
    waiting.length = 0
    // Only an uncaught exception reaches the page as an event of the worker. A rejected promise does not.
    queueMicrotask(() => {
        throw error
    })
}

/**
 * Creates the progress callback of one request. A file that is ready before the first interval has passed sends no message.
 * @param {number|string|undefined} id Identifier of the request.
 * @returns {function(import('../api/types.mjs').ImportProgress): void} Callback for the reader.
 */
function createProgressSender(id) {
    let lastMessageMs = performance.now()
    return ({ stage, progress }) => {
        const nowMs = performance.now()
        if (nowMs - lastMessageMs >= PROGRESS_INTERVAL_MS) {
            lastMessageMs = nowMs
            workerScope.postMessage({ id, stage, progress })
        }
    }
}

/**
 * Reads the file of one request.
 * @param {ImportWorkerRequest} request Format, bytes and settings of the import.
 * @returns {Promise<{result: object, transfer: ArrayBuffer[]}>} Result with binary geometry. An exception of the reader becomes a
 * failed import. Rejects when the modules of the reader cannot be loaded.
 */
async function importFile({ id, format, buffer, params, options, reportProgress }) {
    const read = await loadReader(format)
    if (read === null) {
        return { result: { success: false }, transfer: [] }
    }
    const settings = reportProgress === true ? { ...options, onProgress: createProgressSender(id) } : (options ?? null)
    try {
        return prepareImportResultTransfer(await read(buffer, params ?? null, settings))
    } catch (error) {
        return { result: { success: false, error: error instanceof Error ? error.message : String(error) }, transfer: [] }
    }
}

/**
 * Answers the waiting requests in their order.
 *
 * Requests run one after another. An import that waits for its own mesh workers would otherwise overlap with the next one.
 * @returns {Promise<void>} Resolves when no request is left. Failures raise the `error` event of the worker.
 */
async function answerRequests() {
    isAnswering = true
    while (waiting.length > 0) {
        const request = waiting.shift()
        try {
            const { result, transfer } = await importFile(request)
            workerScope.postMessage({ id: request.id, result }, transfer)
        } catch (error) {
            raiseError(error)
        }
    }
    isAnswering = false
}

/**
 * Accepts one import request.
 * @param {MessageEvent<ImportWorkerRequest>} event Worker message.
 * @returns {void}
 */
function handleMessage(event) {
    clearTimeout(preloadTimer)
    waiting.push(event.data ?? {})
    if (!isAnswering) {
        void answerRequests()
    }
}

/**
 * Loads the STEP reader before the first request.
 *
 * Applications often start their worker before the user has chosen a file. Nearly every module of this reader also serves
 * IGES and BREP files.
 * @returns {Promise<void>} Resolves when the modules are ready or could not be loaded. The latter raises the `error` event.
 */
async function preloadSolidReader() {
    try {
        await loadReader('step')
    } catch (error) {
        // A file that arrived in the meantime reports the failure itself when it needs the same modules.
        if (!isAnswering) {
            raiseError(error)
        }
    }
}

// A request that is already waiting chooses its own reader, so that a VRML file does not load the mesher.
const preloadTimer = setTimeout(preloadSolidReader, PRELOAD_DELAY_MS)
workerScope.addEventListener?.('message', handleMessage)
