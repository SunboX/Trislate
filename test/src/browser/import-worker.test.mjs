import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { restoreImportResultArrays } from '../../../src/browser/import-result-transfer.mjs'
import { buildBoxFixture } from '../../helpers/box.mjs'
import { createVrmlFixture } from '../../helpers/vrml-fixture.mjs'

/**
 * Loads a worker module of its own into a simulated worker scope.
 * @param {import('node:test').TestContext} t Test that owns the scope.
 * @param {string} name Distinguishes the module instances.
 * @returns {Promise<{send: function(unknown): void, receive: function(number): Promise<object[]>}>} Message channel of the worker.
 */
async function startWorker(t, name) {
    const answers = []
    let listener
    let notify = () => {}
    const original = Object.getOwnPropertyDescriptor(globalThis, 'self')
    Object.defineProperty(globalThis, 'self', {
        configurable: true,
        value: {
            addEventListener: (type, handler) => {
                assert.equal(type, 'message')
                listener = handler
            },
            postMessage: (message, transfer) => {
                answers.push({ message: structuredClone(message, { transfer }), transfer })
                notify()
            }
        }
    })
    t.after(() => {
        if (original) {
            Object.defineProperty(globalThis, 'self', original)
        } else {
            delete globalThis.self
        }
    })
    await import(`../../../src/browser/import-worker.mjs?${name}`)
    return {
        send: (data) => listener({ data }),
        receive: async (count) => {
            while (answers.length < count) {
                await new Promise((resolve) => {
                    notify = resolve
                })
            }
            return answers.splice(0, count)
        }
    }
}

test('import worker answers every request in order with the complete result in binary arrays', async (t) => {
    const worker = await startWorker(t, 'order')
    const step = buildBoxFixture({ color: [1, 0.6, 0], faceColors: { 3: [0, 0, 1] } })
    const vrml = createVrmlFixture()
    const requests = [
        { id: 'box', format: 'step', buffer: step, params: { linearUnit: 'inch' }, options: { includeSurfaceNormals: true } },
        { id: 7, format: 'wrl', buffer: vrml },
        { format: 'STP', buffer: new TextDecoder().decode(step) }
    ]
    for (const request of requests) {
        worker.send(request)
    }
    const answers = await worker.receive(requests.length)
    for (const [index, { format, buffer, params = null, options = null, id }] of requests.entries()) {
        const { message, transfer } = answers[index]
        assert.equal(message.id, id)
        const expected = await ReadFile(format, buffer, params, options)
        assert.equal(expected.success, true)
        assert.deepEqual(restoreImportResultArrays(message.result), expected)
        for (const mesh of message.result.meshes) {
            assert.ok(mesh.attributes.position.array instanceof Float64Array)
            assert.ok(mesh.index.array instanceof Uint32Array)
        }
        assert.ok(transfer.length >= 2 * message.result.meshes.length)
    }
    assert.deepEqual([...answers[0].message.result.meshes[0].brep_faces[3].color], [0, 0, 1])
})

test('import worker sends the progress of a request only when it was asked for', async (t) => {
    const worker = await startWorker(t, 'progress')
    const step = buildBoxFixture()
    let clock = 0
    const now = t.mock.method(performance, 'now', () => (clock += 1000))
    worker.send({ id: 'quiet', format: 'step', buffer: step })
    worker.send({ id: 'vrml', format: 'wrl', buffer: createVrmlFixture(), reportProgress: true })
    worker.send({ id: 'box', format: 'step', buffer: step, options: { includeSurfaceNormals: true }, reportProgress: true })
    const messages = []
    while (messages.at(-1)?.id !== 'box' || !messages.at(-1).result) {
        messages.push((await worker.receive(1))[0].message)
    }
    assert.deepEqual(Object.keys(messages[0]), ['id', 'result'])
    assert.deepEqual([messages[1].id, messages[1].result.success], ['vrml', true])
    const reports = messages.slice(2, -1)
    assert.ok(reports.length > 5, `${reports.length} reports`)
    for (const [index, report] of reports.entries()) {
        assert.deepEqual(Object.keys(report), ['id', 'stage', 'progress'])
        assert.equal(report.id, 'box')
        assert.ok(report.progress >= (reports[index - 1]?.progress ?? 0) && report.progress <= 1)
    }
    assert.deepEqual([...new Set(reports.map(({ stage }) => stage))], ['decode', 'parse', 'link', 'semantic', 'mesh', 'serialize'])
    assert.deepEqual(restoreImportResultArrays(messages.at(-1).result), await ReadFile('step', step, null, { includeSurfaceNormals: true }))

    // The file is ready before the first interval has passed.
    now.mock.mockImplementation(() => clock)
    worker.send({ id: 'fast', format: 'step', buffer: step, reportProgress: true })
    const [{ message }] = await worker.receive(1)
    assert.deepEqual([message.id, message.result.success], ['fast', true])
})

test('import worker reports failed requests and continues with the next one', async (t) => {
    const worker = await startWorker(t, 'failure')
    const step = buildBoxFixture()
    for (const request of [
        { id: 1, format: 'step', buffer: 'no exchange file' },
        { id: 2, format: 'unknown', buffer: step },
        // The reader rejects a unit that is no text with an exception.
        { id: 3, format: 'step', buffer: step, params: { linearUnit: 3 } },
        undefined,
        { id: 5, format: 'step', buffer: step }
    ]) {
        worker.send(request)
    }
    const messages = (await worker.receive(5)).map(({ message }) => message)
    assert.deepEqual(
        messages.map(({ id, result }) => [id, result.success]),
        [
            [1, false],
            [2, false],
            [3, false],
            [undefined, false],
            [5, true]
        ]
    )
    assert.match(messages[2].result.error, /non-string/)
})
