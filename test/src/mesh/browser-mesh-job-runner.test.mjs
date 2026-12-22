import test from 'node:test'
import assert from 'node:assert/strict'

import { MeshJobDispatch } from '../../../src/mesh/jobs/browser-runner.mjs'

/**
 * Creates a controllable browser Worker replacement for mesh-runner tests.
 *
 * @param {{workers: object[]}} state Shared fake-worker state.
 * @param {function(object, object): void} handlePostMessage Per-message behavior.
 * @returns {typeof Worker} Fake Worker constructor.
 */
function createFakeWorkerConstructor(state, handlePostMessage) {
    return class FakeMeshWorker {
        /**
         * Records one constructed worker.
         */
        constructor() {
            this.terminated = false
            state.workers.push(this)
        }

        /**
         * Delegates one posted job to the test behavior.
         *
         * @param {object} message Worker message.
         * @returns {void}
         */
        postMessage(message) {
            handlePostMessage(this, message)
        }

        /**
         * Marks the fake worker as terminated.
         *
         * @returns {void}
         */
        terminate() {
            this.terminated = true
        }
    }
}

/**
 * Completes one nested mesh job in a later microtask.
 *
 * @param {object} worker Fake worker instance.
 * @param {object} message Posted mesh-job message.
 * @param {object[]} executions Shared execution records.
 * @returns {void}
 */
function completeNestedJob(worker, message, executions) {
    executions.push({ lane: 'worker', order: message.job.order })
    queueMicrotask(() => {
        worker.onmessage?.({ data: { type: 'progress', faceId: message.job.order } })
        worker.onmessage?.({ data: { type: 'result', result: { lane: 'worker', order: message.job.order } } })
    })
}

test('caller participation preserves two lanes while constructing one nested worker', async () => {
    const state = { workers: [] }
    const executions = []
    const progressFaceIds = []
    const Worker = createFakeWorkerConstructor(state, (worker, message) => completeNestedJob(worker, message, executions))
    const runner = MeshJobDispatch.createRunner({ Worker, includeCaller: true, workerCount: 2, maxWorkerCount: 2 })
    const jobs = Array.from({ length: 6 }, (_, order) => ({ order }))

    const results = await runner(
        jobs,
        async (job) => {
            executions.push({ lane: 'caller', order: job.order })
            await Promise.resolve()
            return { lane: 'caller', order: job.order }
        },
        { reportFaceComplete: (face) => progressFaceIds.push(face.id) }
    )

    assert.equal(state.workers.length, 1)
    assert.equal(state.workers[0].terminated, true)
    assert.deepEqual(
        results.map((result) => result.order).sort((left, right) => left - right),
        jobs.map((job) => job.order)
    )
    assert.deepEqual(
        executions.map((execution) => execution.order).sort((left, right) => left - right),
        jobs.map((job) => job.order)
    )
    assert.equal(new Set(executions.map((execution) => execution.order)).size, jobs.length)
    assert.ok(executions.some((execution) => execution.lane === 'caller'))
    assert.ok(executions.some((execution) => execution.lane === 'worker'))
    assert.ok(progressFaceIds.length > 0)
})

test('default mode keeps every lane in nested workers', async () => {
    const state = { workers: [] }
    const executions = []
    const Worker = createFakeWorkerConstructor(state, (worker, message) => completeNestedJob(worker, message, executions))
    const runner = MeshJobDispatch.createRunner({ Worker, workerCount: 2, maxWorkerCount: 2 })
    const jobs = Array.from({ length: 4 }, (_, order) => ({ order }))

    const results = await runner(jobs, async () => {
        throw new Error('default mode must not execute mesh jobs on the caller')
    })

    assert.equal(state.workers.length, 2)
    assert.equal(executions.length, jobs.length)
    assert.deepEqual(
        results.map((result) => result.order).sort((left, right) => left - right),
        jobs.map((job) => job.order)
    )
})

test('caller rejection terminates its nested peer and rejects once', async () => {
    const state = { workers: [] }
    const Worker = createFakeWorkerConstructor(state, () => {})
    const runner = MeshJobDispatch.createRunner({ Worker, includeCaller: true, workerCount: 2, maxWorkerCount: 2 })

    await assert.rejects(
        runner([{ order: 0 }, { order: 1 }], async () => Promise.reject(new Error('caller failed'))),
        /caller failed/
    )
    assert.equal(state.workers.length, 1)
    assert.equal(state.workers[0].terminated, true)
})

test('nested rejection terminates every worker and rejects once', async () => {
    const state = { workers: [] }
    const Worker = createFakeWorkerConstructor(state, (worker) => {
        queueMicrotask(() => worker.onmessage?.({ data: { type: 'error', message: 'nested failed' } }))
    })
    const runner = MeshJobDispatch.createRunner({ Worker, workerCount: 2, maxWorkerCount: 2 })

    await assert.rejects(
        runner([{ order: 0 }, { order: 1 }], async () => ({ order: -1 })),
        /nested failed/
    )
    assert.equal(state.workers.length, 2)
    assert.equal(
        state.workers.every((worker) => worker.terminated),
        true
    )
})

test('initial nested post rejection terminates every constructed worker', async () => {
    const state = { workers: [] }
    const Worker = createFakeWorkerConstructor(state, () => {
        throw new DOMException('initial mesh clone failed', 'DataCloneError')
    })
    const runner = MeshJobDispatch.createRunner({ Worker, workerCount: 2, maxWorkerCount: 2 })

    await assert.rejects(
        runner([{ order: 0 }, { order: 1 }], async () => ({ order: -1 })),
        /initial mesh clone failed/
    )
    assert.equal(state.workers.length, 2)
    assert.equal(
        state.workers.every((worker) => worker.terminated),
        true
    )
})

test('subsequent nested post rejection terminates the worker and settles the runner', async () => {
    const state = { workers: [] }
    let postCount = 0
    const Worker = createFakeWorkerConstructor(state, () => {
        postCount += 1
        if (postCount === 2) {
            throw new DOMException('subsequent mesh clone failed', 'DataCloneError')
        }
    })
    const runner = MeshJobDispatch.createRunner({ Worker, workerCount: 1, maxWorkerCount: 1 })
    const runPromise = runner([{ order: 0 }, { order: 1 }], async () => ({ order: -1 }))

    assert.equal(postCount, 1)
    state.workers[0].onmessage({ data: { type: 'result', result: { order: 0 } } })
    await assert.rejects(runPromise, /subsequent mesh clone failed/)
    assert.equal(state.workers[0].terminated, true)
})

test('a synchronous caller yields tasks so completed nested workers can claim more jobs', async () => {
    const state = { workers: [] }
    const workerOrders = []
    const Worker = createFakeWorkerConstructor(state, (worker, message) => {
        workerOrders.push(message.job.order)
        setTimeout(() => worker.onmessage?.({ data: { type: 'result', result: { order: message.job.order } } }), 0)
    })
    const runner = MeshJobDispatch.createRunner({ Worker, includeCaller: true, workerCount: 2, maxWorkerCount: 2 })
    const jobs = Array.from({ length: 12 }, (_, order) => ({ order }))
    const results = await runner(jobs, (job) => ({ order: job.order }))
    assert.ok(workerOrders.length > 1, 'Worker message tasks must run before the caller consumes the entire pending queue')
    assert.deepEqual(
        results.map((result) => result.order).sort((a, b) => a - b),
        jobs.map((job) => job.order)
    )
    assert.ok(state.workers.every((worker) => worker.terminated))
})
