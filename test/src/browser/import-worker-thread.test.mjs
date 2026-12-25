import assert from 'node:assert/strict'
import { on } from 'node:events'
import { readFile } from 'node:fs/promises'
import * as nodeModule from 'node:module'
import test from 'node:test'
import { Worker } from 'node:worker_threads'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { restoreImportResultArrays } from '../../../src/browser/import-result-transfer.mjs'
import { createVrmlFixture } from '../../helpers/vrml-fixture.mjs'

const step = await readFile(new URL('../../testfiles/step-scenes/box.step', import.meta.url))
/** The thread cuts the connection with `registerHooks()`, which came with Node.js 22. */
const needsHooks = { skip: !('registerHooks' in nodeModule) }

// Runs the worker module with the message interface of a browser worker. While the thread is offline, it cannot load the STEP
// reader. The message `online` restores the connection, every other message is a request for the worker.
const threadScript = `import { registerHooks } from 'node:module'
    import { parentPort, workerData } from 'node:worker_threads'
    let { isOffline } = workerData
    let send
    globalThis.self = {
        addEventListener: (type, listener) => {
            send = (data) => listener({ data })
        },
        postMessage: (message, transfer) => parentPort.postMessage(message, transfer)
    }
    registerHooks({ resolve: (specifier, context, next) => {
        if (isOffline && specifier.endsWith('/step-importer.mjs')) {
            workerData.arriving.forEach((request) => send(request))
            throw new Error('offline')
        }
        return next(specifier, context)
    } })
    if (workerData.survivesErrors) {
        process.on('uncaughtException', (error) => parentPort.postMessage({ raised: error.message }))
    }
    await import(${JSON.stringify(new URL('../../../src/browser/import-worker.mjs', import.meta.url).href)})
    workerData.waiting.forEach((request) => send(request))
    parentPort.on('message', (data) => {
        if (data === 'online') {
            isOffline = false
        } else {
            send(data)
        }
    })`

/**
 * Starts the import worker module in a thread.
 * @param {import('node:test').TestContext} t Test that owns the thread.
 * @param {object} [options] Course of events in the thread.
 * @param {object[]} [options.waiting=[]] Requests that were sent together with the start of the worker.
 * @param {boolean} [options.isOffline=false] The modules of the STEP reader cannot be loaded.
 * @param {object[]} [options.arriving=[]] Requests that arrive while the worker tries to load the STEP reader offline.
 * @param {boolean} [options.survivesErrors=false] An uncaught exception ends a thread, but not a worker in a browser. With `true` the
 * thread continues as well and reports the exception as the message `{ raised }`.
 * @returns {{ send: function(unknown): void, receive: function(): Promise<object> }} Message channel. `receive` returns the next message and
 * rejects when an exception has ended the thread.
 */
function startThread(t, { waiting = [], isOffline = false, arriving = [], survivesErrors = false } = {}) {
    const thread = new Worker(new URL(`data:text/javascript,${encodeURIComponent(threadScript)}`), {
        workerData: { waiting, isOffline, arriving, survivesErrors }
    })
    t.after(() => thread.terminate())
    const messages = on(thread, 'message')
    return {
        send: (data) => thread.postMessage(data),
        receive: async () => (await messages.next()).value[0]
    }
}

test('a thread loads the plain import worker module and returns the result of the reader', needsHooks, async (t) => {
    const expected = await ReadStepFile(step)
    assert.equal(expected.success, true)
    const thread = startThread(t)
    thread.send({ id: 4, format: 'step', buffer: step })
    const answer = await thread.receive()
    assert.equal(answer.id, 4)
    assert.deepStrictEqual(restoreImportResultArrays(answer.result), expected)
})

test('a reader that cannot be loaded raises the error of the worker', needsHooks, async (t) => {
    const thread = startThread(t, { isOffline: true, waiting: [{ id: 1, format: 'step', buffer: step }] })
    await assert.rejects(thread.receive(), { message: 'offline' })
})

test('the application learns about a missing reader before it sends a file', needsHooks, async (t) => {
    const thread = startThread(t, { isOffline: true })
    await assert.rejects(thread.receive(), { message: 'offline' })
})

test('one error ends all waiting requests and the worker can read later files', needsHooks, async (t) => {
    const thread = startThread(t, {
        isOffline: true,
        survivesErrors: true,
        waiting: [1, 2, 3].map((id) => ({ id, format: 'step', buffer: step }))
    })
    assert.deepEqual(await thread.receive(), { raised: 'offline' })
    thread.send('online')
    thread.send({ id: 4, format: 'step', buffer: step })
    const { id, result } = await thread.receive()
    assert.deepEqual([id, result?.success], [4, true])
})

test('a file for another reader is read when the STEP reader cannot be loaded in advance', needsHooks, async (t) => {
    const thread = startThread(t, {
        isOffline: true,
        survivesErrors: true,
        arriving: [{ id: 1, format: 'wrl', buffer: createVrmlFixture() }]
    })
    const vrml = await thread.receive()
    thread.send('online')
    thread.send({ id: 2, format: 'step', buffer: step })
    const answers = [vrml, await thread.receive()]
    assert.deepEqual(
        answers.map(({ id, result }) => [id, result?.success]),
        [
            [1, true],
            [2, true]
        ]
    )
})
