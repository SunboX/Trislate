import assert from 'node:assert/strict'
import test from 'node:test'
import { MeshJobDispatch } from '../../../src/mesh/jobs/browser-runner.mjs'

/** Installs a stand-in for the built-in browser worker for one test. */
function replaceGlobal(t, name, value) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
        if (original) Object.defineProperty(globalThis, name, original)
        else delete globalThis[name]
    })
}

/** Builds multiple occurrences of independent shapes and shares the same owner map across every occurrence. */
function createJobs() {
    const shapes = [[{ id: 10 }], [{ id: 11 }, { id: 12 }], [{ id: 13 }], [{ id: 14 }]]
    const owners = new Map(shapes.flat().map((face) => [face.id, face]))
    return [1, 0, 2, 0, 3, 1, 2, 3].map((shape, order) => ({
        order,
        faces: shapes[shape],
        options: { meshingSettings: { edgeOwnerSamplingInputs: owners } }
    }))
}

/** Simulates structured cloning, readiness and demand-driven dispatch in a dedicated worker. */
function createWorkerHarness(t, onPost = null) {
    const state = { workers: [], orders: [], ready: 0 }
    class MeshWorker {
        /** Keeps the worker available for protocol and disposal checks. */
        constructor() {
            this.messages = []
            this.terminated = 0
            state.workers.push(this)
        }

        /** Posts a reply from a separate worker task. */
        reply(data) {
            if (!this.terminated) this.onmessage({ data })
        }

        /** Consumes both the bundled shared-owner protocol and the custom single-job protocol. */
        postMessage(message) {
            const received = structuredClone(message)
            this.messages.push(received)
            if (onPost?.(this, received)) return
            if (received.type === 'mesh-job-groups') {
                this.groups = received.groups
                this.progress = received.reportProgress
                queueMicrotask(() => {
                    state.ready += 1
                    this.reply({ type: 'mesh-job-groups-ready' })
                })
            } else if (received.type === 'mesh-job-group') {
                const { groupIndex } = received
                const orders = this.groups[groupIndex].map((job) => job.order)
                state.orders.push(...orders)
                setTimeout(() => {
                    if (this.progress) for (const faceId of orders) this.reply({ type: 'progress', faceId })
                    this.reply({ type: 'mesh-job-group-result', groupIndex, results: orders.map((order) => ({ order })) })
                }, 0)
            } else {
                assert.equal(received.type, 'mesh-job')
                state.orders.push(received.job.order)
                queueMicrotask(() => this.reply({ type: 'result', result: { order: received.job.order } }))
            }
        }

        /** Counts disposal so double settlement is observable. */
        terminate() {
            this.terminated += 1
        }
    }
    replaceGlobal(t, 'Worker', MeshWorker)
    return state
}

for (const includeCaller of [true, false]) {
    test(`bundled workers clone a shared owner graph once per lane (includeCaller=${includeCaller})`, async (t) => {
        const state = createWorkerHarness(t)
        const jobs = createJobs()
        const callerOrders = []
        const progress = []
        const runner = MeshJobDispatch.createRunner({ includeCaller, workerCount: 3 })
        const results = await runner(
            jobs,
            (job) => {
                assert.equal(state.ready, state.workers.length)
                callerOrders.push(job.order)
                return { order: job.order }
            },
            { reportFaceComplete: ({ id }) => progress.push(id) }
        )

        assert.equal(state.workers.length, includeCaller ? 2 : 3)
        for (const worker of state.workers) {
            assert.equal(worker.terminated, 1)
            assert.equal(worker.messages.filter(({ type }) => type === 'mesh-job-groups').length, 1)
            assert.equal(worker.progress, true)
            const owners = worker.groups[0][0].options.meshingSettings.edgeOwnerSamplingInputs
            assert.notEqual(owners, jobs[0].options.meshingSettings.edgeOwnerSamplingInputs)
            for (const group of worker.groups) {
                assert.ok(
                    group.every((job) => job.faces === group[0].faces && job.options.meshingSettings.edgeOwnerSamplingInputs === owners)
                )
                assert.deepEqual(
                    group.map(({ order }) => order),
                    jobs.filter((job) => job.faces[0].id === group[0].faces[0].id).map(({ order }) => order)
                )
            }
            for (const message of worker.messages.slice(1)) assert.deepEqual(Object.keys(message).sort(), ['groupIndex', 'type'])
        }
        assert.equal(callerOrders.length > 0, includeCaller)
        const ascending = (left, right) => left - right
        assert.deepEqual(
            [...callerOrders, ...state.orders].sort(ascending),
            jobs.map(({ order }) => order)
        )
        assert.deepEqual(progress.sort(ascending), state.orders.sort(ascending))
        assert.deepEqual(
            results.map(({ order }) => order).sort(ascending),
            jobs.map(({ order }) => order)
        )
    })
}

test('custom workers and independent owner graphs keep the individual mesh-job protocol', async (t) => {
    const state = createWorkerHarness(t)
    for (const mode of ['constructor', 'url', 'separate owners', 'one wave', 'one shape']) {
        let jobs = createJobs()
        const options = { workerCount: 2 }
        if (mode === 'constructor') options.Worker = globalThis.Worker
        if (mode === 'url') options.workerUrl = '/custom-worker.mjs'
        if (mode === 'separate owners')
            for (const job of jobs) job.options.meshingSettings.edgeOwnerSamplingInputs = new Map([[1, job.faces]])
        if (mode === 'one wave') jobs = jobs.slice(0, 2)
        if (mode === 'one shape') for (const job of jobs) job.faces = jobs[0].faces
        const initialWorkerCount = state.workers.length
        const runner = MeshJobDispatch.createRunner(options)
        const results = await runner(jobs, () => assert.fail('Unexpected caller job'))
        assert.equal(results.length, jobs.length)
        const workers = state.workers.slice(initialWorkerCount)
        assert.ok(workers.every((worker) => worker.terminated === 1 && worker.messages.every(({ type }) => type === 'mesh-job')))
    }
})

for (const stage of ['initial post', 'dispatch post', 'worker error', 'unreadable response', 'unexpected group', 'caller error']) {
    test(`shared owner workers dispose every lane after ${stage}`, async (t) => {
        const state = createWorkerHarness(t, (worker, message) => {
            if (stage === 'initial post' && message.type === 'mesh-job-groups') throw new Error(stage)
            if (message.type !== 'mesh-job-group') return false
            if (stage === 'dispatch post') throw new Error(stage)
            if (stage === 'worker error') queueMicrotask(() => worker.onerror({ message: stage }))
            else if (stage === 'unreadable response') queueMicrotask(() => worker.onmessageerror())
            else if (stage === 'unexpected group')
                queueMicrotask(() => worker.reply({ type: 'mesh-job-group-result', groupIndex: -1, results: [] }))
            else return false
            return true
        })
        const runner = MeshJobDispatch.createRunner({ includeCaller: stage === 'caller error', workerCount: 3 })
        await assert.rejects(
            runner(createJobs(), () => {
                throw new Error('caller error')
            }),
            new RegExp(stage.split(' ')[0], 'i')
        )
        assert.ok(state.workers.every((worker) => worker.terminated === 1))
    })
}

test('a partly constructed worker pool disposes acquired workers and runs each original job through fallback', async (t) => {
    let acquired = 0
    let disposed = 0
    class PartialWorker {
        /** The second nested worker cannot be constructed. */
        constructor() {
            if (acquired++) throw new Error('Cannot construct another module worker')
        }

        /** Records disposal of the first worker. */
        terminate() {
            disposed++
        }
    }
    replaceGlobal(t, 'Worker', PartialWorker)
    const jobs = createJobs()
    const runner = MeshJobDispatch.createRunner({ workerCount: 3 })
    assert.deepEqual(await runner(jobs, (job) => job), jobs)
    assert.equal(disposed, 1)
})

test('bundled worker validates group indexes and runs the same per-occurrence sampler in both protocols', async (t) => {
    let dispatch
    const messages = []
    replaceGlobal(t, 'self', {
        postMessage: (message) => messages.push(message),
        addEventListener: (_, handler) => {
            dispatch = handler
        }
    })
    await import('../../../src/mesh/jobs/mesh-worker.mjs?group-protocol-test')
    const jobs = [1, 4].map((order) => ({ order, nodeId: order + 8, nodeOrder: order + 7, groupOrder: order + 2, faces: [], options: {} }))
    dispatch({ data: { type: 'mesh-job-groups', groups: [jobs], reportProgress: false } })
    assert.deepEqual(messages.pop(), { type: 'mesh-job-groups-ready' })
    dispatch({ data: { type: 'mesh-job-group', groupIndex: 0 } })
    const group = messages.pop()
    for (const job of jobs) dispatch({ data: { type: 'mesh-job', job, jobId: job.order } })
    assert.deepEqual(group, { type: 'mesh-job-group-result', groupIndex: 0, results: messages.splice(0).map(({ result }) => result) })
    for (const data of [
        { type: 'mesh-job-group', groupIndex: -1 },
        { type: 'mesh-job-group', groupIndex: '0' },
        { type: 'mesh-job-groups', groups: [null] }
    ]) {
        dispatch({ data })
        assert.equal(messages.pop().type, 'error')
    }
})
