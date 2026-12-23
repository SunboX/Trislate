import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Worker } from 'node:worker_threads'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { restoreImportResultArrays } from '../../../src/browser/import-result-transfer.mjs'

/**
 * Sends one request to the import worker module that runs in a thread.
 * @param {object} request Message for the worker.
 * @returns {Promise<object>} First answer.
 */
async function requestFromWorker(request) {
    const url = new URL('../../../src/browser/import-worker.mjs', import.meta.url).href
    const script = `import { parentPort } from 'node:worker_threads'
        globalThis.self = {
            addEventListener: (type, listener) => parentPort.on(type, (data) => listener({ data })),
            postMessage: (message, transfer) => parentPort.postMessage(message, transfer)
        }
        await import(${JSON.stringify(url)})`
    const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(script)}`))
    try {
        return await new Promise((resolve, reject) => {
            worker.once('message', resolve)
            worker.once('error', reject)
            worker.postMessage(request)
        })
    } finally {
        await worker.terminate()
    }
}

test('a thread loads the plain import worker module and returns the result of the reader', async () => {
    const step = await readFile(new URL('../../testfiles/step-scenes/box.step', import.meta.url))
    const expected = await ReadStepFile(step)
    assert.equal(expected.success, true)
    const answer = await requestFromWorker({ id: 4, format: 'step', buffer: step })
    assert.equal(answer.id, 4)
    assert.deepStrictEqual(restoreImportResultArrays(answer.result), expected)
})
