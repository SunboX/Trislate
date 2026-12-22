import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'
import { clearTimeout as stopWatchdog, setImmediate as afterCurrentTask, setTimeout as startWatchdog } from 'node:timers'

import { MeshJobDispatch } from '../../../src/mesh/jobs/browser-runner.mjs'

/**
 * @import { MeshJob, MeshLaneReport } from '../../../src/mesh/jobs/types.mjs'
 */

const UNREADABLE_TEXT = 'Unreadable failure value.'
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
 * Stands in for a job the sampler cannot mesh.
 * @returns {never} Always throws.
 */
function failJob() {
    throw new Error('degenerate face')
}

/**
 * Builds three jobs in import order.
 * @returns {MeshJob[]} Jobs without faces, which the fake lanes never read.
 */
function createJobs() {
    return [{ order: 0 }, { order: 1 }, { order: 2 }]
}

/**
 * Awaits a dispatch and turns one that never settles into a failure of the awaiting test instead of a cancelled file.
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
 * Creates a lane report observer that keeps every report it receives.
 * @returns {{reports: MeshLaneReport[], onLaneReport: (report: MeshLaneReport) => void}} The collected reports and the observer.
 */
function collectReports() {
    /** @type {MeshLaneReport[]} */
    const reports = []
    /**
     * Collects the lane report.
     * @param {MeshLaneReport} report Outcome of the settled dispatch.
     * @returns {void}
     */
    const onLaneReport = (report) => {
        reports.push(report)
    }
    return { reports, onLaneReport }
}

/**
 * Creates a Worker constructor that throws, like an environment that refuses to construct workers.
 * @param {unknown} thrown Value the constructor throws.
 * @returns {typeof Worker} Constructor that never produces a worker.
 */
function createBlockedWorker(thrown) {
    return class BlockedWorker {
        /**
         * Refuses the construction.
         * @throws {unknown} Always, with the configured value.
         */
        constructor() {
            throw thrown
        }
    }
}

/**
 * Worker whose script never starts: it constructs normally and a later task fires a plain `error` event at it.
 */
class UnstartableWorker {
    /**
     * Schedules the start-up error.
     */
    constructor() {
        this.onerror = null
        setTimeout(() => this.onerror?.({ type: 'error' }), 0)
    }

    /**
     * Accepts a message and never answers it.
     * @returns {void}
     */
    postMessage() {}

    /**
     * Accepts disposal.
     * @returns {void}
     */
    terminate() {}
}

// A pool of workers that never start, and a Worker constructor that throws: the two ways a dispatch ends up on the
// calling thread, with one lane report each.
const LOST_POOLS = [
    { name: 'lost lanes', Worker: UnstartableWorker },
    { name: 'constructor fallback', Worker: createBlockedWorker(new Error('Cannot construct a module worker')) }
]

test('a throwing onLaneReport changes neither a resolved nor a rejected outcome', async () => {
    let reportCount = 0
    /**
     * Observer that fails after it was called.
     * @returns {never} Always throws.
     */
    const onLaneReport = () => {
        reportCount += 1
        throw new Error('observer failed')
    }
    const runner = MeshJobDispatch.createRunner({ Worker: UnstartableWorker, workerCount: 2, onLaneReport })
    const jobs = createJobs()

    const results = await settled(runner(jobs, echoJob))
    assert.deepEqual(results.map((result) => result.order).sort(ascending), [0, 1, 2])
    assert.equal(reportCount, 1)

    await assert.rejects(settled(runner(jobs, failJob)), /^Error: degenerate face$/)
    assert.equal(reportCount, 2)
})

test('a rejecting asynchronous onLaneReport changes no outcome and leaves no unhandled rejection', async (t) => {
    const unhandled = []
    /**
     * Records a rejection that reached the process without a handler.
     * @param {unknown} reason Rejection reason.
     * @returns {void}
     */
    const recordUnhandled = (reason) => {
        unhandled.push(reason)
    }
    process.on('unhandledRejection', recordUnhandled)
    t.after(() => process.off('unhandledRejection', recordUnhandled))
    let reportCount = 0
    /**
     * Asynchronous observer that fails after it was called.
     * @returns {Promise<never>} Always rejects.
     */
    const onLaneReport = async () => {
        reportCount += 1
        throw new Error('observer failed')
    }
    const jobs = createJobs()

    for (const { Worker } of LOST_POOLS) {
        const runner = MeshJobDispatch.createRunner({ Worker, workerCount: 2, onLaneReport })
        const results = await settled(runner(jobs, echoJob))
        assert.deepEqual(results.map((result) => result.order).sort(ascending), [0, 1, 2])
        await assert.rejects(settled(runner(jobs, failJob)), /^Error: degenerate face$/)
    }
    // Node reports a rejection as unhandled when the microtasks of the task that produced it have drained.
    await new Promise((resolve) => afterCurrentTask(resolve))
    assert.equal(reportCount, 4)
    assert.deepEqual(unhandled, [])
})

test('the constructor fallback delivers one report with the construct signal', async () => {
    const terminated = []
    class PartialWorker {
        /**
         * Constructs the first worker only. Any further nested worker cannot be constructed.
         * @throws {Error} For every worker after the first.
         */
        constructor() {
            if (terminated.length > 0) {
                throw new Error('Cannot construct another module worker')
            }
            terminated.push(0)
        }

        /**
         * Counts disposal of the worker that was constructed.
         * @returns {void}
         */
        terminate() {
            terminated[0] += 1
        }
    }
    const { reports, onLaneReport } = collectReports()
    const runner = MeshJobDispatch.createRunner({ Worker: PartialWorker, workerCount: 3, onLaneReport })
    const jobs = [{ order: 0 }, { order: 1 }, { order: 2 }, { order: 3 }]
    const losses = [{ signal: 'construct', message: 'Cannot construct another module worker' }]

    assert.deepEqual(await runner(jobs, echoJob), jobs)
    assert.deepEqual(terminated, [1])
    assert.deepEqual(reports, [{ jobCount: 4, plannedWorkers: 3, lostWorkers: 3, workerJobs: 0, callerJobs: 4, losses, failure: null }])

    terminated.length = 0
    reports.length = 0
    await assert.rejects(
        runner(jobs, async () => Promise.reject(new Error('degenerate face'))),
        /^Error: degenerate face$/
    )
    assert.deepEqual(terminated, [1])
    assert.deepEqual(reports, [
        { jobCount: 4, plannedWorkers: 3, lostWorkers: 3, workerJobs: 0, callerJobs: 0, losses, failure: 'degenerate face' }
    ])
})

test('a thrown value without a string form neither fails the constructor fallback nor replaces a job failure', async () => {
    const withoutPrototype = Object.create(null)
    const withFailingConversion = {
        /**
         * Refuses the string conversion.
         * @returns {never} Always throws.
         * @throws {RangeError} Always.
         */
        toString() {
            throw new RangeError('no string form')
        }
    }
    const jobs = createJobs()
    const losses = [{ signal: 'construct', message: UNREADABLE_TEXT }]

    for (const thrown of [withoutPrototype, withFailingConversion]) {
        const Worker = createBlockedWorker(thrown)
        /**
         * Stands in for a job that rejects with the unprintable value.
         * @returns {Promise<never>} Always rejects.
         */
        const rejectJob = () => Promise.reject(thrown)
        /**
         * Accepts the unprintable value as the unchanged rejection reason.
         * @param {unknown} reason Rejection reason of the runner.
         * @returns {boolean} Whether it is the value the job rejected with.
         */
        const isThrownValue = (reason) => reason === thrown

        // Without an observer nothing has to read the thrown value.
        const silentRunner = MeshJobDispatch.createRunner({ Worker, workerCount: 2 })
        assert.deepEqual(await silentRunner(jobs, echoJob), jobs)
        await assert.rejects(silentRunner(jobs, rejectJob), isThrownValue)

        const { reports, onLaneReport } = collectReports()
        const runner = MeshJobDispatch.createRunner({ Worker, workerCount: 2, onLaneReport })
        assert.deepEqual(await runner(jobs, echoJob), jobs)
        await assert.rejects(runner(jobs, rejectJob), isThrownValue)
        assert.deepEqual(reports, [
            { jobCount: 3, plannedWorkers: 2, lostWorkers: 2, workerJobs: 0, callerJobs: 3, losses, failure: null },
            { jobCount: 3, plannedWorkers: 2, lostWorkers: 2, workerJobs: 0, callerJobs: 0, losses, failure: UNREADABLE_TEXT }
        ])
    }
})

for (const { name, Worker } of LOST_POOLS) {
    test(`${name}: the report gives the failure as a string when the message of the rejection reason is none`, async () => {
        const reason = Object.assign(new Error('degenerate face'), { message: 42 })
        /**
         * Stands in for a job that throws an Error whose message was replaced by a number.
         * @returns {never} Always throws.
         */
        const throwReason = () => {
            throw reason
        }
        const { reports, onLaneReport } = collectReports()
        const runner = MeshJobDispatch.createRunner({ Worker, workerCount: 2, onLaneReport })

        await assert.rejects(settled(runner(createJobs(), throwReason)), (error) => error === reason)
        assert.equal(reports.length, 1)
        assert.equal(reports[0].failure, '42')
    })
}
