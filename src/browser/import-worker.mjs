import { ReadFile } from '../api/read-file.mjs'
import { prepareImportResultTransfer } from './import-result-transfer.mjs'

/** @import { ImportWorkerRequest } from './types.mjs' */

const workerScope = globalThis.self ?? globalThis
let queue = Promise.resolve()

/**
 * Reads the file of one request.
 * @param {ImportWorkerRequest} request Format, bytes and settings of the import.
 * @returns {Promise<{result: object, transfer: ArrayBuffer[]}>} Result with binary geometry. An exception becomes a failed import.
 */
async function importFile({ format, buffer, params, options }) {
    try {
        return prepareImportResultTransfer(await ReadFile(format, buffer, params ?? null, options ?? null))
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
    const request = event.data ?? {}
    queue = queue.then(async () => {
        const { result, transfer } = await importFile(request)
        workerScope.postMessage({ id: request.id, result }, transfer)
    })
}

workerScope.addEventListener?.('message', handleMessage)
