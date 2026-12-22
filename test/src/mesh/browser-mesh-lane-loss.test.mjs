import assert from 'node:assert/strict'
import test from 'node:test'
import { clearTimeout as stopWatchdog, setTimeout as startWatchdog } from 'node:timers'

import { MeshJobDispatch } from '../../../src/mesh/jobs/browser-runner.mjs'

/**
 * @import { TestContext } from 'node:test'
 * @import { ParallelMeshOptions } from '../../../src/api/types.mjs'
 * @import { MeshJob, MeshLaneReport, RunMeshJob } from '../../../src/mesh/jobs/types.mjs'
 */

/**
 * Start-up fate of one fake worker. `ok` answers like a running worker. Every other fate fires `error` before any
 * message: `lost` a plain event without a message, `lost-with-message` an event that carries a message,
 * `lost-without-event` a handler call without an event object, and `stale` a plain event followed by a result, an
 * unreadable response and a second `error` that were queued before the lane was given up.
 * @typedef {'ok'|'lost'|'lost-with-message'|'lost-without-event'|'stale'} LaneFate
 */

/**
 * Instance surface of the fake workers a harness constructs.
 * @typedef {object} FakeLaneWorker
 * @property {number} index Construction order within the harness.
 * @property {LaneFate} fate Start-up fate of this worker.
 * @property {number} terminated Number of `terminate()` calls.
 * @property {number} prevented Number of `preventDefault()` calls on this worker's `error` events.
 * @property {object[]} posts Structured clones of the messages posted to this worker.
 * @property {object[]} unanswered Posts a running worker has received and not answered yet, oldest first.
 * @property {((event: {data: object}) => void)|null} onmessage Message handler installed by the dispatch.
 * @property {((event?: object) => void)|null} onerror Error handler installed by the dispatch.
 * @property {(() => void)|null} onmessageerror Unreadable-message handler installed by the dispatch.
 * @property {(() => void)} failToStart Fires the start-up `error` event of a lost worker.
 * @property {(data: object) => void} deliver Delivers a message unless the worker was terminated.
 * @property {(() => void)} answer Answers the oldest unanswered post within the calling task.
 * @property {(message?: string) => object} createErrorEvent Builds an `error` event whose cancellation is counted.
 */

/**
 * @typedef {object} LaneHarnessOptions
 * @property {number} [replyDelay] Milliseconds a running worker takes to answer. Defaults to 0.
 * @property {number|null} [errorDelay] Milliseconds after construction at which a lost worker fires `error`. With `null`
 * the test chooses the moment by calling `failToStart()`. Defaults to 1.
 * @property {boolean} [manual] Whether the test delivers every answer of a running worker by hand with `answer()`, which fixes
 * the order of the events. Defaults to false: a running worker answers by itself after `replyDelay`.
 * @property {((worker: FakeLaneWorker, message: object) => boolean)|null} [onPost] Scripted reaction to a posted message.
 * Returning true replaces the built-in answer.
 */

/**
 * @typedef {object} LaneHarnessState
 * @property {FakeLaneWorker[]} workers Every constructed worker in construction order.
 * @property {number[]} workerOrders Orders of the jobs that running workers executed.
 * @property {number} deliveredResults Individual job results that running workers delivered.
 * @property {number} readyWorkers Running workers that acknowledged the group payload.
 */

/**
 * @typedef {object} ObservedDispatch
 * @property {Promise<object[]>} outcome Promise returned by the runner.
 * @property {number[]} callerOrders Orders of the jobs the caller lane executed, in execution order.
 * @property {number[]} progress Face ids reported by worker lanes and by the caller lane.
 * @property {MeshLaneReport[]} reports Every lane report the dispatch delivered.
 */

const LOAD_ERROR_TEXT = 'Uncaught ReferenceError: window is not defined'
const UNSTARTED_TEXT = 'Mesh worker could not start.'
// A dispatch in these tests settles within milliseconds. The margin only has to outlast a stalled machine.
const SETTLE_TIMEOUT_MS = 5000

/**
 * Orders job numbers ascending.
 * @param {number} left First job order.
 * @param {number} right Second job order.
 * @returns {number} Negative, zero or positive comparison result.
 */
function ascending(left, right) {
    return left - right
}

/**
 * Executes a job the way a healthy lane does in these tests.
 * @param {MeshJob} job Job to execute.
 * @returns {{order: number}} Result that identifies its job.
 */
function echoJob(job) {
    return { order: job.order }
}

/**
 * Stands in for a caller lane that must not be used.
 * @returns {never} Always throws, which fails the dispatch and the test.
 */
function forbiddenCallerJob() {
    return assert.fail('the caller lane must stay free while a worker lane lives')
}

/**
 * Waits for a number of milliseconds.
 * @param {number} milliseconds Delay.
 * @returns {Promise<void>} Resolves in a later timer task.
 */
function pause(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/**
 * Awaits a dispatch and turns one that never settles into a failure of the awaiting test. A lane rule that loses
 * work leaves the runner promise pending with an empty event loop, which would otherwise cancel the whole file.
 * The watchdog bypasses `globalThis.setTimeout`, which one scenario counts.
 * @param {Promise<object[]>} outcome Promise returned by the runner.
 * @returns {Promise<object[]>} The runner's results; rejects with the runner's reason or when it does not settle.
 */
async function settled(outcome) {
    let watchdog
    const hung = new Promise((_, reject) => {
        watchdog = startWatchdog(() => reject(new Error('the dispatch never settled')), SETTLE_TIMEOUT_MS)
    })
    try {
        return await Promise.race([outcome, hung])
    } finally {
        stopWatchdog(watchdog)
    }
}

/**
 * Waits until the dispatch under test reached an observable state.
 * @param {() => boolean} condition Reports whether the state is reached.
 * @returns {Promise<void>} Resolves once the condition holds; fails the test when it never does.
 */
async function waitFor(condition) {
    for (let turn = 0; turn < 2000 && !condition(); turn += 1) {
        await pause(1)
    }
    assert.ok(condition(), 'the awaited dispatch state was never reached')
}

/**
 * Installs a stand-in for a browser global for the duration of one test.
 * @param {TestContext} t Test whose completion restores the original.
 * @param {string} name Global property name.
 * @param {unknown} value Replacement.
 * @returns {void}
 */
function replaceGlobal(t, name, value) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
    t.after(() => {
        if (original) {
            Object.defineProperty(globalThis, name, original)
        } else {
            delete globalThis[name]
        }
    })
}

/**
 * Builds eight jobs for one protocol. The group variant qualifies for the bundled group protocol: several
 * occurrences of four independent shapes that all share one edge-owner map.
 * @param {'individual'|'group'} protocol Protocol the jobs are meant for.
 * @returns {MeshJob[]} Jobs in import order.
 */
function createJobs(protocol) {
    if (protocol === 'individual') {
        return Array.from({ length: 8 }, (_, order) => ({ order }))
    }
    const shapes = [[{ id: 10 }], [{ id: 11 }, { id: 12 }], [{ id: 13 }], [{ id: 14 }]]
    const owners = new Map(shapes.flat().map((face) => [face.id, face]))
    return [1, 0, 2, 0, 3, 1, 2, 3].map((shape, order) => ({
        order,
        faces: shapes[shape],
        options: { meshingSettings: { edgeOwnerSamplingInputs: owners } }
    }))
}

/**
 * Selects the protocol through the runner options: a custom Worker constructor keeps the individual protocol, the
 * global one enables the bundled group protocol.
 * @param {TestContext} t Test that owns the global replacement.
 * @param {'individual'|'group'} protocol Protocol to exercise.
 * @param {typeof Worker} Worker Fake Worker constructor.
 * @param {ParallelMeshOptions} options Remaining runner options.
 * @returns {ParallelMeshOptions} Options for `MeshJobDispatch.createRunner`.
 */
function poolOptions(t, protocol, Worker, options) {
    if (protocol === 'individual') {
        return { ...options, Worker }
    }
    replaceGlobal(t, 'Worker', Worker)
    return options
}

/**
 * Creates fake dedicated workers whose start-up fate is chosen per constructed instance.
 * @param {(index: number) => LaneFate} fateOf Chooses the fate from the construction order.
 * @param {LaneHarnessOptions} [options] Timing and scripted reactions.
 * @returns {{state: LaneHarnessState, Worker: typeof Worker}} Shared observations and the fake constructor.
 */
function createLaneHarness(fateOf, { replyDelay = 0, errorDelay = 1, manual = false, onPost = null } = {}) {
    /** @type {LaneHarnessState} */
    const state = { workers: [], workerOrders: [], deliveredResults: 0, readyWorkers: 0 }

    class FakeWorker {
        /**
         * Registers the worker and schedules the start-up error of a lost lane.
         */
        constructor() {
            this.index = state.workers.length
            this.fate = fateOf(this.index)
            this.terminated = 0
            this.prevented = 0
            this.posts = []
            this.unanswered = []
            this.groups = null
            this.onmessage = null
            this.onerror = null
            this.onmessageerror = null
            state.workers.push(this)
            if (this.fate !== 'ok' && errorDelay !== null) {
                setTimeout(() => this.failToStart(), errorDelay)
            }
        }

        /**
         * Builds an `error` event whose cancellation is counted on this worker.
         * @param {string} [message] Message of an ErrorEvent; omitted for the plain event of a script that never started.
         * @returns {{type: string, message?: string, preventDefault: () => void}} Event passed to `onerror`.
         */
        createErrorEvent(message) {
            const event = {
                type: 'error',
                /**
                 * Counts the cancellation.
                 * @returns {void}
                 */
                preventDefault: () => {
                    this.prevented += 1
                }
            }
            if (message !== undefined) {
                event.message = message
            }
            return event
        }

        /**
         * Fires the start-up `error` event in the shape this worker's fate prescribes.
         * @returns {void}
         */
        failToStart() {
            if (this.fate === 'lost-without-event') {
                this.onerror?.()
            } else {
                this.onerror?.(this.createErrorEvent(this.fate === 'lost-with-message' ? LOAD_ERROR_TEXT : undefined))
            }
        }

        /**
         * Delivers a message the way a live worker does: nothing arrives after `terminate()`.
         * @param {object} data Protocol message.
         * @returns {void}
         */
        deliver(data) {
            if (!this.terminated) {
                this.onmessage?.({ data })
            }
        }

        /**
         * Receives a structured clone of the message. A running worker answers it after `replyDelay`, or when the
         * test calls `answer()` in a manual pool.
         * @param {object} message Protocol message from the dispatch.
         * @returns {void}
         */
        postMessage(message) {
            const received = structuredClone(message)
            this.posts.push(received)
            if (onPost?.(this, received)) {
                return
            }
            if (this.fate === 'stale' && received.type === 'mesh-job') {
                this.queueStaleEvents(received.job.order)
            }
            if (this.fate !== 'ok') {
                return
            }
            this.unanswered.push(received)
            if (!manual) {
                setTimeout(() => this.answer(), replyDelay)
            }
        }

        /**
         * Answers the oldest unanswered post the way the bundled worker does: the group payload with its
         * acknowledgement, a group or a job with one progress message per job and the result.
         * @returns {void}
         */
        answer() {
            const post = this.unanswered.shift()
            if (post.type === 'mesh-job-groups') {
                this.groups = post.groups
                state.readyWorkers += 1
                this.deliver({ type: 'mesh-job-groups-ready' })
                return
            }
            const orders = post.type === 'mesh-job-group' ? this.groups[post.groupIndex].map((job) => job.order) : [post.job.order]
            state.workerOrders.push(...orders)
            for (const faceId of orders) {
                this.deliver({ type: 'progress', faceId })
            }
            if (post.type === 'mesh-job-group') {
                this.deliver({ type: 'mesh-job-group-result', groupIndex: post.groupIndex, results: orders.map((order) => ({ order })) })
            } else {
                this.deliver({ type: 'result', result: { order: post.job.order } })
                state.deliveredResults += 1
            }
        }

        /**
         * Queues a result, an unreadable response and a second `error` that reach the dispatch after the lane was
         * given up. The handlers are captured now, as an event loop that already holds the events would do, so
         * that clearing the handler properties is not what keeps them out.
         * @param {number} order Order of the job the stale result claims to answer.
         * @returns {void}
         */
        queueStaleEvents(order) {
            const { onmessage, onerror, onmessageerror } = this
            setTimeout(() => {
                onmessage({ data: { type: 'result', result: { order, stale: true } } })
                onmessageerror()
                onerror(this.createErrorEvent())
            }, 3)
        }

        /**
         * Counts disposal so that a second termination is observable.
         * @returns {void}
         */
        terminate() {
            this.terminated += 1
        }
    }

    return { state, Worker: FakeWorker }
}

/**
 * Scripted custom worker that reports progress for its job and then throws.
 * @param {FakeLaneWorker} worker Worker that received the message.
 * @param {{job: MeshJob}} message Posted `mesh-job` message.
 * @returns {boolean} True, because the built-in answer is replaced.
 */
function failAfterProgress(worker, message) {
    setTimeout(() => {
        worker.deliver({ type: 'progress', faceId: message.job.order })
        worker.onerror?.(worker.createErrorEvent('Uncaught TypeError: custom worker threw'))
    }, 0)
    return true
}

/**
 * Scripted worker whose first response cannot be deserialized.
 * @param {FakeLaneWorker} worker Worker that received the message.
 * @returns {boolean} True, because the built-in answer is replaced.
 */
function answerUnreadably(worker) {
    setTimeout(() => worker.onmessageerror?.(), 0)
    return true
}

/**
 * Scripted custom worker without try/catch: job 0 throws in whichever worker runs it, every other job succeeds.
 * @param {FakeLaneWorker} worker Worker that received the message.
 * @param {{job: MeshJob}} message Posted `mesh-job` message.
 * @returns {boolean} True, because the built-in answer is replaced.
 */
function throwOnFirstJob(worker, message) {
    setTimeout(() => {
        if (message.job.order === 0) {
            worker.onerror?.(worker.createErrorEvent('Uncaught Error: bad job 0'))
        } else {
            worker.deliver({ type: 'result', result: echoJob(message.job) })
        }
    }, 0)
    return true
}

/**
 * Scripted pool in which the first worker answers its job twice and every other worker stays busy.
 * @param {FakeLaneWorker} worker Worker that received the message.
 * @param {{job: MeshJob}} message Posted `mesh-job` message.
 * @returns {boolean} True, because the built-in answer is replaced.
 */
function answerTwice(worker, message) {
    if (worker.index === 0) {
        setTimeout(() => {
            worker.deliver({ type: 'result', result: echoJob(message.job) })
            worker.deliver({ type: 'result', result: echoJob(message.job) })
        }, 0)
    }
    return true
}

/**
 * Scripted custom worker whose start-up `error` fires from inside `postMessage`, before the dispatch has reached
 * the lanes after it. A worker with another fate keeps the built-in answer.
 * @param {FakeLaneWorker} worker Worker that received the message.
 * @returns {boolean} Whether the built-in answer is replaced.
 */
function failInsidePost(worker) {
    if (worker.fate === 'ok') {
        return false
    }
    worker.failToStart()
    return true
}

/**
 * Lists the job orders posted to each worker, in posting order.
 * @param {LaneHarnessState} state Harness observations.
 * @returns {number[][]} One list per constructed worker.
 */
function postedJobOrders(state) {
    return state.workers.map((worker) => worker.posts.map((post) => post.job.order))
}

/**
 * Starts one dispatch and collects everything its caller can observe.
 * @param {ParallelMeshOptions} options Runner options. `onLaneReport` is supplied here.
 * @param {MeshJob[]} jobs Jobs in import order.
 * @param {RunMeshJob} [runJob] Job execution on the caller lane. Defaults to a healthy lane.
 * @returns {ObservedDispatch} Runner promise and live observations.
 */
function startDispatch(options, jobs, runJob = echoJob) {
    /** @type {ObservedDispatch} */
    const observed = { outcome: null, callerOrders: [], progress: [], reports: [] }
    /**
     * Collects the lane report.
     * @param {MeshLaneReport} report Outcome of the settled dispatch.
     * @returns {void}
     */
    const onLaneReport = (report) => {
        observed.reports.push(report)
    }
    /**
     * Records a caller lane execution. The importer's caller lane reports its faces itself, not through the runner.
     * @param {MeshJob} job Job claimed by the caller lane.
     * @returns {object|Promise<object>} Result of the supplied job execution.
     */
    const runCallerJob = (job) => {
        observed.callerOrders.push(job.order)
        observed.progress.push(job.order)
        return runJob(job)
    }
    /**
     * Records a face that a worker lane reported through the runner.
     * @param {{id: number|null}} face Completed face.
     * @returns {void}
     */
    const reportFaceComplete = ({ id }) => {
        observed.progress.push(id)
    }
    const runner = MeshJobDispatch.createRunner({ ...options, onLaneReport })
    observed.outcome = runner(jobs, runCallerJob, { reportFaceComplete })
    return observed
}

/**
 * Asserts what every resolved dispatch owes its caller: each job and face exactly once, no stale result, each
 * worker terminated exactly once, and one consistent lane report.
 * @param {ObservedDispatch} run Observations of the dispatch.
 * @param {object[]} results Resolved results.
 * @param {MeshJob[]} jobs Jobs that were dispatched.
 * @param {LaneHarnessState} state Harness observations.
 * @returns {MeshLaneReport} The single lane report, for scenario-specific assertions.
 */
function assertEachJobOnce(run, results, jobs, state) {
    const orders = jobs.map((job) => job.order)
    assert.deepEqual(results.map((result) => result.order).sort(ascending), orders)
    assert.ok(
        results.every((result) => result.stale !== true),
        'a stale result was accepted'
    )
    assert.deepEqual(run.progress.slice().sort(ascending), orders, 'each face is reported exactly once')
    assert.deepEqual(
        state.workers.map((worker) => worker.terminated),
        state.workers.map(() => 1),
        'each worker is terminated exactly once'
    )
    assert.equal(run.reports.length, 1)
    const [report] = run.reports
    assert.equal(report.jobCount, jobs.length)
    assert.equal(report.workerJobs + report.callerJobs, jobs.length)
    assert.equal(report.callerJobs, run.callerOrders.length)
    assert.equal(report.failure, null)
    return report
}

for (const protocol of ['individual', 'group']) {
    test(`${protocol} protocol: when every lane fails to start, the caller runs each job exactly once`, async (t) => {
        const { state, Worker } = createLaneHarness(() => 'lost')
        const jobs = createJobs(protocol)
        const run = startDispatch(poolOptions(t, protocol, Worker, { workerCount: 4 }), jobs)
        const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

        assert.equal(state.workers.length, 4)
        for (const worker of state.workers) {
            assert.deepEqual(
                worker.posts.map((post) => post.type),
                [protocol === 'group' ? 'mesh-job-groups' : 'mesh-job']
            )
            assert.equal(worker.prevented, 1)
            assert.deepEqual([worker.onmessage, worker.onerror, worker.onmessageerror], [null, null, null])
        }
        assert.deepEqual(
            run.callerOrders.slice().sort(ascending),
            jobs.map((job) => job.order)
        )
        assert.deepEqual(report, {
            jobCount: 8,
            plannedWorkers: 4,
            lostWorkers: 4,
            workerJobs: 0,
            callerJobs: 8,
            losses: Array.from({ length: 4 }, () => ({ signal: 'start', message: UNSTARTED_TEXT })),
            failure: null
        })
    })

    test(`${protocol} protocol: when one of three lanes fails to start, its peers absorb the work`, async (t) => {
        const { state, Worker } = createLaneHarness((index) => (index === 1 ? 'lost' : 'ok'), { replyDelay: 2 })
        const jobs = createJobs(protocol)
        const run = startDispatch(poolOptions(t, protocol, Worker, { workerCount: 3 }), jobs, forbiddenCallerJob)
        const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

        assert.deepEqual(
            state.workers.map((worker) => worker.prevented),
            [0, 1, 0]
        )
        assert.deepEqual(
            state.workerOrders.slice().sort(ascending),
            jobs.map((job) => job.order)
        )
        assert.deepEqual(report, {
            jobCount: 8,
            plannedWorkers: 3,
            lostWorkers: 1,
            workerJobs: 8,
            callerJobs: 0,
            losses: [{ signal: 'start', message: UNSTARTED_TEXT }],
            failure: null
        })
    })
}

test('a healthy pool reports every job on its worker lanes and no loss', async () => {
    const { state, Worker } = createLaneHarness(() => 'ok')
    const jobs = createJobs('individual')
    const run = startDispatch({ Worker, workerCount: 3 }, jobs, forbiddenCallerJob)
    const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

    assert.ok(state.workers.every((worker) => worker.prevented === 0))
    assert.deepEqual(report, { jobCount: 8, plannedWorkers: 3, lostWorkers: 0, workerJobs: 8, callerJobs: 0, losses: [], failure: null })
})

test('a lane lost after its peer went idle hands the requeued job to that peer', async () => {
    // Two jobs on two lanes: lane 0 answers, finds the queue empty and waits for nothing. Only then lane 1 is lost.
    const { state, Worker } = createLaneHarness((index) => (index === 1 ? 'lost' : 'ok'), { errorDelay: null })
    const jobs = [{ order: 0 }, { order: 1 }]
    const run = startDispatch({ Worker, workerCount: 2 }, jobs, forbiddenCallerJob)
    await waitFor(() => state.deliveredResults === 1)
    state.workers[1].failToStart()
    const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

    assert.deepEqual(
        state.workers[0].posts.map((post) => post.job.order),
        [0, 1]
    )
    assert.equal(report.lostWorkers, 1)
    assert.equal(report.workerJobs, 2)
})

test('a lane lost while its peers are busy leaves the requeued job to the next lane that answers', async () => {
    // Lanes 0 and 1 have answered once and hold their second job when lane 2 is lost with job 2.
    const { state, Worker } = createLaneHarness((index) => (index === 2 ? 'lost' : 'ok'), { errorDelay: null, manual: true })
    const jobs = createJobs('individual').slice(0, 6)
    const run = startDispatch({ Worker, workerCount: 3 }, jobs, forbiddenCallerJob)
    const [first, second, lost] = state.workers
    first.answer()
    second.answer()
    lost.failToStart()
    assert.deepEqual(postedJobOrders(state), [[0, 3], [1, 4], [2]], 'a lane that holds a job is not handed a second one')
    second.answer()
    assert.deepEqual(postedJobOrders(state), [[0, 3], [1, 4, 2], [2]], 'the requeued job goes before fresh work')
    first.answer()
    first.answer()
    second.answer()
    const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

    assert.deepEqual(postedJobOrders(state), [[0, 3, 5], [1, 4, 2], [2]])
    assert.equal(report.lostWorkers, 1)
    assert.equal(report.workerJobs, 6)
})

test('a lane that fails inside its first post leaves its job to the lanes that are started after it', async () => {
    // A custom Worker may fire `error` from inside postMessage. Lanes 1 and 2 have neither handlers nor work then.
    const { state, Worker } = createLaneHarness((index) => (index === 0 ? 'lost' : 'ok'), {
        errorDelay: null,
        manual: true,
        onPost: failInsidePost
    })
    const jobs = createJobs('individual').slice(0, 5)
    const run = startDispatch({ Worker, workerCount: 3 }, jobs, forbiddenCallerJob)
    const running = state.workers.slice(1)
    assert.deepEqual(postedJobOrders(state), [[0], [0], [1]], 'each started lane holds one job, the requeued one first')
    while (running.some((worker) => worker.unanswered.length > 0)) {
        for (const worker of running) {
            assert.ok(worker.unanswered.length <= 1, 'no lane ever holds two jobs')
            if (worker.unanswered.length > 0) {
                worker.answer()
            }
        }
    }
    const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

    assert.deepEqual(postedJobOrders(state), [[0], [0, 2, 4], [1, 3]])
    assert.equal(report.lostWorkers, 1)
    assert.equal(report.workerJobs, 5)
})

test('the caller lane restarts when its last peer is lost after the caller ran dry', async () => {
    const { state, Worker } = createLaneHarness(() => 'lost', { errorDelay: null })
    const jobs = [{ order: 0 }, { order: 1 }]
    const run = startDispatch({ Worker, includeCaller: true, workerCount: 2 }, jobs)
    await waitFor(() => run.callerOrders.length === 1)
    // The caller yields one zero timeout after its job, finds no work and ends its loop before this later timer.
    await pause(5)
    assert.deepEqual(run.callerOrders, [1])
    state.workers[0].failToStart()
    const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

    assert.equal(state.workers.length, 1)
    assert.deepEqual(run.callerOrders, [1, 0])
    assert.equal(report.lostWorkers, 1)
    assert.equal(report.callerJobs, 2)
})

test('lanes lost while a caller job is pending do not start a second caller loop', async () => {
    const { state, Worker } = createLaneHarness(() => 'lost', { errorDelay: null })
    const jobs = createJobs('individual').slice(0, 6)
    /** @type {(() => void)[]} Releases of the caller jobs that are in flight. */
    const pending = []
    const run = startDispatch({ Worker, includeCaller: true, workerCount: 3 }, jobs, (job) => {
        return new Promise((resolve) => {
            pending.push(() => resolve(echoJob(job)))
        })
    })
    assert.deepEqual(run.callerOrders, [2])
    state.workers[0].failToStart()
    state.workers[1].failToStart()
    assert.deepEqual(run.callerOrders, [2], 'the running caller loop takes the requeued jobs, a second loop must not start')
    for (let released = 0; released < jobs.length; released += 1) {
        assert.equal(pending.length, 1, 'caller jobs never overlap')
        pending.shift()()
        // The loop continues in a microtask and claims its next job before this task.
        await pause(0)
    }
    const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

    assert.deepEqual(run.callerOrders, [2, 0, 1, 3, 4, 5], 'requeued jobs in the order of their loss, then fresh work')
    assert.equal(report.lostWorkers, 2)
    assert.equal(report.callerJobs, 6)
})

for (const moment of ['before', 'after']) {
    test(`group protocol: a configured caller lane starts when a lane is lost ${moment} its peer is ready`, async (t) => {
        // The surviving lane needs 20 ms per answer, so it cannot finish every group before the caller lane starts.
        const { state, Worker } = createLaneHarness((index) => (index === 0 ? 'lost' : 'ok'), {
            replyDelay: 20,
            errorDelay: moment === 'before' ? 1 : null
        })
        const jobs = createJobs('group')
        const run = startDispatch(poolOptions(t, 'group', Worker, { includeCaller: true, workerCount: 3 }), jobs, (job) => {
            assert.equal(state.readyWorkers, 1, 'the caller lane waits until every live lane acknowledged the payload')
            return echoJob(job)
        })
        if (moment === 'after') {
            await waitFor(() => state.readyWorkers === 1)
            assert.deepEqual(run.callerOrders, [], 'the caller lane waits for a live lane that is not ready yet')
            state.workers[0].failToStart()
        }
        const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

        assert.equal(state.workers.length, 2)
        assert.ok(run.callerOrders.length > 0, 'the caller is a configured lane and must not wait for a lost peer')
        assert.ok(state.workerOrders.length > 0)
        assert.equal(report.plannedWorkers, 2)
        assert.equal(report.lostWorkers, 1)
        assert.equal(report.workerJobs, state.workerOrders.length)
    })
}

test('a result, an unreadable response and a second error queued by a retired lane are ignored', async () => {
    const { state, Worker } = createLaneHarness(() => 'stale')
    const jobs = [{ order: 0 }, { order: 1 }, { order: 2 }, { order: 3 }]
    const run = startDispatch({ Worker, workerCount: 2 }, jobs, async (job) => {
        // Keeps the dispatch open until the stale events of both lanes have arrived.
        await pause(5)
        return echoJob(job)
    })
    const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

    assert.deepEqual(
        state.workers.map((worker) => worker.prevented),
        [1, 1]
    )
    assert.equal(report.lostWorkers, 2)
    assert.equal(report.callerJobs, 4)
})

test('group protocol: events that arrive after the dispatch resolved change nothing', async (t) => {
    // Lane 0 completes every group. Lane 1 has not answered when the dispatch resolves: its start-up error and a
    // progress message of each lane were still queued at that moment.
    const { state, Worker } = createLaneHarness((index) => (index === 1 ? 'lost' : 'ok'), { errorDelay: null, manual: true })
    const jobs = createJobs('group')
    const run = startDispatch(poolOptions(t, 'group', Worker, { workerCount: 2 }), jobs, forbiddenCallerJob)
    const [busy, silent] = state.workers
    while (busy.unanswered.length > 0) {
        busy.answer()
    }
    const results = await settled(run.outcome)
    const delivered = structuredClone(run.reports)
    silent.failToStart()
    for (const worker of state.workers) {
        // Not through `deliver`: these messages were queued before the worker was terminated.
        worker.onmessage?.({ data: { type: 'progress', faceId: -1 } })
    }
    const report = assertEachJobOnce(run, results, jobs, state)

    assert.deepEqual(run.reports, delivered, 'the delivered report is not changed afterwards')
    assert.equal(silent.prevented, 0)
    assert.deepEqual(
        silent.posts.map((post) => post.type),
        ['mesh-job-groups']
    )
    assert.equal(report.lostWorkers, 0)
    assert.equal(report.workerJobs, 8)
})

test('a lane lost after the dispatch rejected is neither retired nor reported', async () => {
    const { state, Worker } = createLaneHarness((index) => (index === 1 ? 'lost' : 'ok'), { errorDelay: null, manual: true })
    const run = startDispatch({ Worker, workerCount: 2 }, createJobs('individual').slice(0, 4), forbiddenCallerJob)
    const [failing, late] = state.workers
    failing.deliver({ type: 'progress', faceId: 0 })
    failing.onerror(failing.createErrorEvent('Uncaught Error: worker threw'))
    // Within the same task the dispatch has failed and its cleanup has not run yet.
    late.failToStart()
    await assert.rejects(settled(run.outcome), /^Error: Uncaught Error: worker threw$/)
    // Once more after the cleanup.
    late.failToStart()

    assert.deepEqual(
        state.workers.map((worker) => [worker.terminated, worker.prevented]),
        [
            [1, 0],
            [1, 0]
        ]
    )
    assert.deepEqual(run.callerOrders, [])
    assert.deepEqual(run.reports, [
        {
            jobCount: 4,
            plannedWorkers: 2,
            lostWorkers: 0,
            workerJobs: 0,
            callerJobs: 0,
            losses: [],
            failure: 'Uncaught Error: worker threw'
        }
    ])
})

test('an error before any message retires the lane whatever the event carries', async () => {
    const { state, Worker } = createLaneHarness((index) => (index === 0 ? 'lost-with-message' : 'lost-without-event'))
    const jobs = [{ order: 0 }, { order: 1 }, { order: 2 }]
    const run = startDispatch({ Worker, workerCount: 2 }, jobs)
    const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

    assert.deepEqual(report.losses, [
        { signal: 'start', message: LOAD_ERROR_TEXT },
        { signal: 'start', message: UNSTARTED_TEXT }
    ])
    assert.equal(report.callerJobs, 3)
})

test('a deterministic job failure still fails the import after every lane was lost', async () => {
    const { state, Worker } = createLaneHarness(() => 'lost')
    const failure = new Error('degenerate face')
    const run = startDispatch({ Worker, workerCount: 2 }, [{ order: 0 }, { order: 1 }, { order: 2 }], (job) => {
        if (job.order === 1) {
            throw failure
        }
        return echoJob(job)
    })

    await assert.rejects(settled(run.outcome), (error) => error === failure)
    assert.deepEqual(
        state.workers.map((worker) => worker.terminated),
        [1, 1]
    )
    assert.deepEqual(run.callerOrders, [0, 1])
    assert.equal(run.reports.length, 1)
    assert.deepEqual(run.reports[0], {
        jobCount: 3,
        plannedWorkers: 2,
        lostWorkers: 2,
        workerJobs: 0,
        callerJobs: 1,
        losses: Array.from({ length: 2 }, () => ({ signal: 'start', message: UNSTARTED_TEXT })),
        failure: 'degenerate face'
    })
})

test('an error from a lane that has answered and holds no work rejects instead of retiring the lane', async () => {
    // Lane 0 answers job 0 and finds the queue empty; lane 1 still holds job 1. Whether a lane has answered decides,
    // not whether it holds work: an answered lane is never retired.
    const { state, Worker } = createLaneHarness(() => 'ok', { errorDelay: null, manual: true })
    const run = startDispatch({ Worker, workerCount: 2 }, [{ order: 0 }, { order: 1 }], forbiddenCallerJob)
    const [idle] = state.workers
    idle.answer()
    idle.onerror(idle.createErrorEvent('Uncaught RangeError: idle worker failed'))

    await assert.rejects(settled(run.outcome), /^Error: Uncaught RangeError: idle worker failed$/)
    assert.deepEqual(postedJobOrders(state), [[0], [1]])
    assert.deepEqual(
        state.workers.map((worker) => [worker.terminated, worker.prevented]),
        [
            [1, 0],
            [1, 0]
        ]
    )
    assert.deepEqual(run.reports, [
        {
            jobCount: 2,
            plannedWorkers: 2,
            lostWorkers: 0,
            workerJobs: 1,
            callerJobs: 0,
            losses: [],
            failure: 'Uncaught RangeError: idle worker failed'
        }
    ])
})

test('an error before any message whose message is empty or not a string records the fixed loss text', async () => {
    const { state, Worker } = createLaneHarness(() => 'lost', { errorDelay: null })
    const jobs = [{ order: 0 }, { order: 1 }, { order: 2 }]
    const run = startDispatch({ Worker, workerCount: 3 }, jobs)
    const messages = ['', 42, { text: 'not a string' }]
    state.workers.forEach((worker, index) => {
        worker.onerror({ ...worker.createErrorEvent(), message: messages[index] })
    })
    const report = assertEachJobOnce(run, await settled(run.outcome), jobs, state)

    assert.deepEqual(
        report.losses,
        messages.map(() => ({ signal: 'start', message: UNSTARTED_TEXT }))
    )
    assert.equal(report.callerJobs, 3)
})

test('an error after the lane sent progress rejects and runs nothing on the caller', async () => {
    const { state, Worker } = createLaneHarness(() => 'ok', { onPost: failAfterProgress })
    const run = startDispatch({ Worker, workerCount: 2 }, [{ order: 0 }, { order: 1 }])

    await assert.rejects(settled(run.outcome), /^Error: Uncaught TypeError: custom worker threw$/)
    assert.deepEqual(run.callerOrders, [])
    assert.deepEqual(
        state.workers.map((worker) => [worker.terminated, worker.prevented]),
        [
            [1, 0],
            [1, 0]
        ]
    )
    assert.deepEqual(run.reports, [
        {
            jobCount: 2,
            plannedWorkers: 2,
            lostWorkers: 0,
            workerJobs: 0,
            callerJobs: 0,
            losses: [],
            failure: 'Uncaught TypeError: custom worker threw'
        }
    ])
})

test('an unreadable response before any message rejects and runs nothing on the caller', async () => {
    const { state, Worker } = createLaneHarness(() => 'ok', { onPost: answerUnreadably })
    const run = startDispatch({ Worker, workerCount: 2 }, [{ order: 0 }, { order: 1 }])

    await assert.rejects(settled(run.outcome), /^Error: Mesh worker produced an unreadable response\.$/)
    assert.deepEqual(run.callerOrders, [])
    assert.ok(state.workers.every((worker) => worker.terminated === 1))
    assert.equal(run.reports.length, 1)
    assert.equal(run.reports[0].lostWorkers, 0)
})

test('an uncaught job exception before any message is retried on a surviving lane and still fails the import', async () => {
    const { state, Worker } = createLaneHarness(() => 'ok', { onPost: throwOnFirstJob })
    const run = startDispatch({ Worker, workerCount: 2 }, [{ order: 0 }, { order: 1 }, { order: 2 }])

    await assert.rejects(settled(run.outcome), /^Error: Uncaught Error: bad job 0$/)
    assert.deepEqual(run.callerOrders, [])
    assert.deepEqual(
        state.workers.map((worker) => worker.posts.map((post) => post.job.order)),
        [[0], [1, 0]]
    )
    assert.deepEqual(
        state.workers.map((worker) => worker.terminated),
        [1, 1]
    )
    assert.equal(run.reports.length, 1)
    assert.equal(run.reports[0].lostWorkers, 1)
    assert.equal(run.reports[0].failure, 'Uncaught Error: bad job 0')
})

test('an individual result from a live lane with nothing in flight rejects with a protocol error', async () => {
    // Lane 0 answers its only job twice. Lane 1 stays busy, so the dispatch is still open for the second answer.
    const { state, Worker } = createLaneHarness(() => 'ok', { onPost: answerTwice })
    const run = startDispatch({ Worker, workerCount: 2 }, [{ order: 0 }, { order: 1 }])

    await assert.rejects(settled(run.outcome), /^Error: Mesh worker returned an unexpected job result\.$/)
    assert.deepEqual(run.callerOrders, [])
    assert.deepEqual(
        state.workers.map((worker) => worker.terminated),
        [1, 1]
    )
    assert.equal(run.reports.length, 1)
    assert.equal(run.reports[0].workerJobs, 1)
    assert.equal(run.reports[0].failure, 'Mesh worker returned an unexpected job result.')
})

test('the caller loop schedules no timeout once no worker lane is live', async (t) => {
    const { state, Worker } = createLaneHarness(() => 'lost', { errorDelay: null })
    const jobs = createJobs('individual')
    const timeouts = t.mock.method(globalThis, 'setTimeout')
    const run = startDispatch({ Worker, includeCaller: true, workerCount: 2 }, jobs)
    // The caller already awaits its first job. Its only peer is lost before that job's continuation runs.
    state.workers[0].failToStart()
    const results = await settled(run.outcome)
    const timeoutCount = timeouts.mock.callCount()
    const report = assertEachJobOnce(run, results, jobs, state)

    assert.equal(timeoutCount, 0, 'a zero timeout per job costs about 4 ms each in a browser and yields to nobody')
    assert.deepEqual(run.callerOrders, [1, 0, 2, 3, 4, 5, 6, 7])
    assert.equal(report.lostWorkers, 1)
})
