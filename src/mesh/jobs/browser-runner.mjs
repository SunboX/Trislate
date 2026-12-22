/**
 * @import { ParallelMeshOptions } from '../../api/types.mjs'
 * @import { DispatchOptions, MeshJob, MeshLaneLoss, MeshLaneReport, MeshLaneReportCallback } from './types.mjs'
 * @import { MeshProgressContext, MeshWorkerLane, RunMeshJob, WorkerPoolOptions } from './types.mjs'
 */

/**
 * Owns job assignment, result collection, and worker cleanup for one import.
 *
 * A worker lane that fires `error` before it has delivered any message is treated as unavailable: either its script
 * never started, or it threw before its first message. The dispatch retires that lane and finishes its work on the
 * remaining lanes, or on the calling thread when none is left. Every other failure rejects the dispatch. The
 * distinction rests on the order of the observed events alone, never on the shape of the event or on the browser.
 */
export class MeshJobDispatch {
    static #DEFAULT_WORKER_COUNT = 2
    static #DEFAULT_MAX_WORKER_COUNT = 4
    // Loss text for an `error` event without a message, which is what a script that could not be fetched produces.
    static #UNSTARTED_WORKER_MESSAGE = 'Mesh worker could not start.'
    // Report text for a thrown value that has no usable string conversion.
    static #UNREADABLE_FAILURE_MESSAGE = 'Unreadable failure value.'

    /** @type {Map<Worker, MeshWorkerLane>} Live worker lanes. A retired lane leaves the map, so membership is ownership. */
    #lanes
    /** @type {number[]} Work indexes taken back from retired lanes, claimed first in, first out before fresh work. */
    #requeued = []
    /** @type {MeshLaneLoss[]} One record per retired lane. */
    #losses = []
    #plannedWorkers
    #workerJobs = 0
    #callerJobs = 0
    // Guards the restartable caller loop against a second concurrent instance.
    #callerRunning = false
    #jobs
    #runJob
    #context
    #options
    #groups
    #workCount
    #results = []
    #nextJobIndex = 0
    #settled = false
    #resolve
    #reject

    /**
     * Records the worker lanes and ordered work for one dispatch.
     * @param {Worker[]} workers Already constructed module workers.
     * @param {MeshJob[]} jobs Jobs in import order.
     * @param {RunMeshJob} runJob Executes one job on the caller lane.
     * @param {MeshProgressContext|null} context Optional face completion callback.
     * @param {DispatchOptions} options Caller participation, progress and lane report settings.
     * @param {MeshJob[][]|null} groups Optional shared-graph job groups.
     */
    constructor(workers, jobs, runJob, context, options, groups) {
        this.#lanes = new Map(workers.map((worker) => [worker, { workIndex: -1, responded: false, ready: false }]))
        this.#plannedWorkers = workers.length
        this.#jobs = jobs
        this.#runJob = runJob
        this.#context = context
        this.#options = options
        this.#groups = groups
        this.#workCount = groups?.length ?? jobs.length
    }

    /**
     * Runs the dispatch and owns cleanup and the lane report on success or failure.
     * @returns {Promise<object[]>} Completed results in arrival order.
     * @throws {Error} Rejects with the first failure of a worker lane that has answered, of the transport, or of the
     * caller's `runJob`.
     */
    async run() {
        let rejected = false
        let reason
        try {
            return await new Promise((resolve, reject) => {
                this.#resolve = resolve
                this.#reject = reject
                this.#start()
            })
        } catch (error) {
            rejected = true
            reason = error
            throw error
        } finally {
            this.#settled = true
            // Retired lanes were terminated when they left the map, so each worker is terminated exactly once.
            MeshJobDispatch.#terminateWorkers(this.#lanes.keys())
            MeshJobDispatch.#sendReport(this.#options.onLaneReport, () => ({
                jobCount: this.#jobs.length,
                plannedWorkers: this.#plannedWorkers,
                lostWorkers: this.#losses.length,
                workerJobs: this.#workerJobs,
                callerJobs: this.#callerJobs,
                // A copy: the observer keeps the report, and the dispatch keeps its own records.
                losses: this.#losses.slice(),
                failure: rejected ? MeshJobDispatch.#failureText(reason) : null
            }))
        }
    }

    /**
     * Registers the event handlers before sending work to each lane.
     * @returns {void}
     */
    #start() {
        for (const worker of this.#lanes.keys()) {
            if (this.#settled) {
                break
            }
            this.#listen(worker)
            if (this.#groups) {
                this.#post(worker, {
                    type: 'mesh-job-groups',
                    groups: this.#groups,
                    reportProgress: this.#options.reportProgress && typeof this.#context?.reportFaceComplete === 'function'
                })
            } else {
                this.#assignNextJob(worker)
            }
        }
        this.#wakeCaller()
    }

    /**
     * Installs the three handlers that route one worker's events into the dispatch.
     * @param {Worker} worker Lane to observe.
     * @returns {void}
     */
    #listen(worker) {
        /**
         * Routes a protocol message of this lane.
         * @param {MessageEvent<object>} event Message event whose data is the protocol message.
         * @returns {void}
         */
        worker.onmessage = ({ data }) => this.#receive(worker, data ?? {})
        /**
         * Routes an `error` event of this lane.
         * @param {ErrorEvent|Event|null|undefined} event Event fired at the Worker object.
         * @returns {void}
         */
        worker.onerror = (event) => this.#receiveError(worker, event)
        /**
         * Routes a `messageerror` event of this lane, fired for a message that could not be deserialized.
         * @returns {void}
         */
        worker.onmessageerror = () => this.#receiveUnreadable(worker)
    }

    /**
     * Starts the caller loop when the calling thread is due to work and is not working already.
     * It is due when no worker lane is live, whatever `includeCaller` says, because nobody else can finish the import.
     * Otherwise it works only as a configured lane, and in the group protocol only once every live lane is ready.
     * @returns {void}
     */
    #wakeCaller() {
        if (this.#settled || this.#callerRunning) {
            return
        }
        if (this.#lanes.size > 0) {
            if (!this.#options.includeCaller) {
                return
            }
            if (this.#groups) {
                // Let each nested worker start before synchronous work on the caller lane. A retired lane is
                // no longer in the map, so the caller does not wait for a worker that will never be ready.
                for (const lane of this.#lanes.values()) {
                    if (!lane.ready) {
                        return
                    }
                }
            }
        }
        void this.#runCallerJobs()
    }

    /**
     * Separates a lane that has contributed nothing from a failure reported by a lane that has answered.
     *
     * An `error` that precedes every message of a lane has two possible sources, and the dispatch does not tell
     * them apart. HTML Standard, "run a worker": when the script cannot be fetched or has an error to rethrow
     * (network error, wrong MIME type, CSP block, parse error, a nested worker the embedder refuses to start),
     * `new Worker()` returns normally and a task later fires `error` at the Worker object. Or the script ran and
     * threw before it posted anything ("Runtime script errors"). In both cases the lane is retired and its work is
     * retried elsewhere. A job that throws wherever it runs still rejects the dispatch: on a lane that has
     * answered, or at the latest on the calling thread. An `error` after the lane's first message is an uncaught
     * exception of a script that has already answered, and it rejects the dispatch at once.
     * A worker that is not a live lane owns nothing: its event is stale and ignored.
     * @param {Worker} worker Sender.
     * @param {ErrorEvent|Event|null|undefined} event Event fired at the Worker object.
     * @returns {void}
     */
    #receiveError(worker, event) {
        const lane = this.#lanes.get(worker)
        if (this.#settled || !lane) {
            return
        }
        if (lane.responded) {
            this.#fail(new Error(event?.message || 'Mesh worker failed.'))
            return
        }
        this.#retire(worker, lane, event)
    }

    /**
     * Fails the dispatch on a response of a live lane that could not be deserialized.
     * A worker that is not a live lane owns nothing: its event is stale and ignored, like its messages and errors.
     * @param {Worker} worker Sender.
     * @returns {void}
     */
    #receiveUnreadable(worker) {
        if (this.#lanes.has(worker)) {
            this.#fail(new Error('Mesh worker produced an unreadable response.'))
        }
    }

    /**
     * Gives up a lane that fired `error` before its first message and moves its work to the lanes that can still do it.
     * @param {Worker} worker Lane to retire; it is terminated here and nowhere else.
     * @param {MeshWorkerLane} lane Its bookkeeping, already known to hold no response.
     * @param {ErrorEvent|Event|null|undefined} event The `error` event that revealed the loss.
     * @returns {void}
     */
    #retire(worker, lane, event) {
        // HTML Standard, "report an exception": the ErrorEvent fired at a Worker object is cancelable, and one that
        // is not canceled is reported again for the global scope that owns the Worker object. The loss is handled
        // here, so it must not surface there. The plain event of a script that never started need not be
        // cancelable; canceling it then has no effect, and a browser that makes it cancelable gets it canceled.
        event?.preventDefault?.()
        this.#lanes.delete(worker)
        // An event queued before terminate() must not reach the dispatch through a retired lane.
        worker.onmessage = null
        worker.onerror = null
        worker.onmessageerror = null
        worker.terminate()
        this.#losses.push({
            signal: 'start',
            message: typeof event?.message === 'string' && event.message ? event.message : MeshJobDispatch.#UNSTARTED_WORKER_MESSAGE
        })
        // Individual protocol: the job posted at start. Group protocol: nothing, because a group index is
        // assigned only after 'mesh-job-groups-ready', and a lane that sent it has responded.
        if (lane.workIndex >= 0) {
            this.#requeued.push(lane.workIndex)
        }
        // A lane that found the queue empty waits for no further message, so nothing else would hand it the
        // requeued work. A lane that holds work takes the requeued item when it answers. `responded` excludes a
        // lane that `#start` has not reached yet, which can only be seen here when a Worker fires `error` from
        // inside `postMessage`; `#start` assigns that lane its work itself. In the group protocol nothing is
        // ever requeued, so the loop ends at its first check there.
        for (const [peer, peerLane] of this.#lanes) {
            if (this.#settled || this.#requeued.length === 0) {
                break
            }
            if (peerLane.workIndex < 0 && peerLane.responded) {
                this.#assignNextJob(peer)
            }
        }
        this.#wakeCaller()
    }

    /**
     * Claims the next pending item exactly once across caller and worker lanes.
     * Work taken back from a retired lane is older than any unclaimed work and goes first.
     * @returns {number} Work index, or -1 after settlement or exhaustion.
     */
    #claimNextJob() {
        if (this.#settled) {
            return -1
        }
        if (this.#requeued.length > 0) {
            return this.#requeued.shift()
        }
        return this.#nextJobIndex >= this.#workCount ? -1 : this.#nextJobIndex++
    }

    /**
     * Fails the dispatch once and prevents any lane from claiming further work.
     * @param {unknown} error Rejection reason.
     * @returns {void}
     */
    #fail(error) {
        if (!this.#settled) {
            this.#settled = true
            this.#reject(error)
        }
    }

    /**
     * Records a completed job and resolves once every job has returned.
     * @param {object} result Completed mesh job output.
     * @param {boolean} fromCaller Whether the calling thread produced the result; selects the report counter.
     * @returns {boolean} Whether the dispatch is now settled.
     */
    #complete(result, fromCaller) {
        if (this.#settled) {
            return true
        }
        if (fromCaller) {
            this.#callerJobs += 1
        } else {
            this.#workerJobs += 1
        }
        this.#results.push(result)
        if (this.#results.length < this.#jobs.length) {
            return false
        }
        this.#settled = true
        this.#resolve(this.#results)
        return true
    }

    /**
     * Posts a plain protocol message and fails the dispatch on transport errors.
     * @param {Worker} worker Target lane.
     * @param {object} message Structured-cloneable protocol message.
     * @returns {void}
     */
    #post(worker, message) {
        try {
            worker.postMessage(message)
        } catch (error) {
            this.#fail(error instanceof Error ? error : new Error(String(error), { cause: error }))
        }
    }

    /**
     * Assigns the next job or group to one live worker that holds no work.
     * @param {Worker} worker Target lane.
     * @returns {void}
     */
    #assignNextJob(worker) {
        const lane = this.#lanes.get(worker)
        const index = this.#claimNextJob()
        // Recorded before posting: the lane owns the item from the moment it is claimed.
        lane.workIndex = index
        if (index < 0) {
            return
        }
        if (this.#groups) {
            this.#post(worker, { type: 'mesh-job-group', groupIndex: index })
        } else {
            const job = this.#jobs[index]
            this.#post(worker, { type: 'mesh-job', jobId: job.order, job })
        }
    }

    /**
     * Handles job results, group readiness, and progress from a worker lane.
     * A worker that is not a live lane owns nothing: its messages are stale and ignored.
     * @param {Worker} worker Sender.
     * @param {{type?: string, faceId?: number|null, result?: object, groupIndex?: number, results?: object[], message?: string}} message Worker response.
     * @returns {void}
     */
    #receive(worker, message) {
        const lane = this.#lanes.get(worker)
        if (this.#settled || !lane) {
            return
        }
        lane.responded = true
        if (message.type === 'progress') {
            this.#context?.reportFaceComplete?.({ id: message.faceId ?? null })
        } else if (!this.#groups && message.type === 'result') {
            this.#receiveResult(worker, lane, message.result)
        } else if (this.#groups && message.type === 'mesh-job-groups-ready' && !lane.ready) {
            lane.ready = true
            this.#assignNextJob(worker)
            this.#wakeCaller()
        } else if (this.#groups && message.type === 'mesh-job-group-result') {
            this.#receiveGroup(worker, lane, message)
        } else if (message.type === 'error') {
            this.#fail(new Error(message.message || 'Mesh worker failed.'))
        }
    }

    /**
     * Accepts an individual job result only from a lane that holds a job.
     * The protocol carries no job identity the dispatch relies on, so the lane's own in-flight item decides
     * whether a result is owed; an unsolicited one would otherwise be counted as another job's result.
     * @param {Worker} worker Sender.
     * @param {MeshWorkerLane} lane Bookkeeping of the sender.
     * @param {object} result Completed mesh job output.
     * @returns {void}
     */
    #receiveResult(worker, lane, result) {
        if (lane.workIndex < 0) {
            this.#fail(new Error('Mesh worker returned an unexpected job result.'))
            return
        }
        lane.workIndex = -1
        if (!this.#complete(result, false)) {
            this.#assignNextJob(worker)
        }
    }

    /**
     * Validates the group response against the work assigned to this worker.
     * @param {Worker} worker Sender.
     * @param {MeshWorkerLane} lane Bookkeeping of the sender.
     * @param {{groupIndex?: number, results?: object[]}} message Group response.
     * @returns {void}
     */
    #receiveGroup(worker, lane, message) {
        const index = lane.workIndex
        if (
            index < 0 ||
            message.groupIndex !== index ||
            !Array.isArray(message.results) ||
            message.results.length !== this.#groups[index].length
        ) {
            this.#fail(new Error('Mesh worker returned an unexpected job group.'))
            return
        }
        lane.workIndex = -1
        for (const result of message.results) {
            if (this.#complete(result, false)) {
                return
            }
        }
        this.#assignNextJob(worker)
    }

    /**
     * Executes the caller lane and yields a task between jobs for worker messages.
     * The loop ends when it finds no work, and `#wakeCaller` starts it again when a retired lane hands work back.
     * @returns {Promise<void>} Resolves when there is no more work for this lane. Never rejects; a failing job fails the dispatch.
     */
    async #runCallerJobs() {
        this.#callerRunning = true
        const runJob = this.#runJob
        try {
            while (!this.#settled) {
                const index = this.#claimNextJob()
                if (index < 0) {
                    return
                }
                if (this.#groups) {
                    for (const job of this.#groups[index]) {
                        if (this.#complete(await runJob(job), true)) {
                            return
                        }
                    }
                } else if (this.#complete(await runJob(this.#jobs[index]), true)) {
                    return
                }
                // Awaiting a synchronous result only yields a microtask. A task boundary lets finished workers
                // receive their next assignment. Without a live worker lane nobody waits for that boundary, and
                // it is not free: HTML Standard, "timer initialization steps", raises a timeout below 4 ms to
                // 4 ms once timers nest deeper than five levels, which a chain of yields reaches after a few jobs.
                if (this.#lanes.size > 0) {
                    await new Promise((resolve) => setTimeout(resolve, 0))
                }
            }
        } catch (error) {
            this.#fail(error instanceof Error ? error : new Error(String(error), { cause: error }))
        } finally {
            this.#callerRunning = false
        }
    }

    /**
     * Creates a browser Worker-backed mesh job runner when the runtime supports module workers.
     *
     * @param {ParallelMeshOptions|boolean|null} [options=null] Parallel mesh options; `true` and `null` select the defaults.
     * @param {boolean} [reportProgress=true] Whether the importer has a face progress listener.
     * @returns {((jobs: MeshJob[], runJob: RunMeshJob, context?: MeshProgressContext|null) => Promise<object[]>)|null} Mesh job
     * runner, or `null` when no Worker constructor exists.
     */
    static createRunner(options = null, reportProgress = true) {
        const runnerOptions = typeof options === 'object' && options ? options : {}
        const WorkerConstructor = runnerOptions.Worker ?? globalThis.Worker
        if (typeof WorkerConstructor !== 'function') {
            return null
        }

        const workerUrl = runnerOptions.workerUrl ?? new URL('./mesh-worker.mjs', import.meta.url)
        return async (jobs, runJob, context = null) =>
            MeshJobDispatch.#dispatch(jobs, runJob, context, {
                WorkerConstructor,
                includeCaller: runnerOptions.includeCaller === true,
                bundledWorker: runnerOptions.Worker == null && runnerOptions.workerUrl == null,
                reportProgress,
                onLaneReport: runnerOptions.onLaneReport,
                maxWorkerCount: runnerOptions.maxWorkerCount,
                workerCount: runnerOptions.workerCount,
                workerUrl
            })
    }

    /**
     * Runs mesh jobs in a temporary browser Worker pool.
     * An empty job list plans no lane and sends no lane report.
     *
     * @param {MeshJob[]} jobs One import's jobs.
     * @param {RunMeshJob} runJob Executes one job in the caller lane.
     * @param {MeshProgressContext|null} context Optional progress callbacks.
     * @param {WorkerPoolOptions} options Worker construction and dispatch settings.
     * @returns {Promise<object[]>} Mesh job results.
     */
    static async #dispatch(jobs, runJob, context, options) {
        if ((jobs?.length ?? 0) === 0) {
            return []
        }

        const workerCount = MeshJobDispatch.#resolveWorkerCount(options, jobs.length)
        const nestedWorkerCount = options.includeCaller ? Math.max(0, workerCount - 1) : workerCount
        const groups = nestedWorkerCount > 0 && options.bundledWorker ? MeshJobDispatch.#groupJobs(jobs, workerCount) : null
        const workers = []
        try {
            for (let index = 0; index < nestedWorkerCount; index += 1) {
                workers.push(new options.WorkerConstructor(options.workerUrl, { type: 'module' }))
            }
        } catch (error) {
            MeshJobDispatch.#terminateWorkers(workers)
            return await MeshJobDispatch.#runWithoutWorkers(jobs, runJob, nestedWorkerCount, error, options.onLaneReport)
        }

        return await new MeshJobDispatch(workers, jobs, runJob, context, options, groups).run()
    }

    /**
     * Runs every job on the calling thread after the Worker constructor threw, and reports the abandoned pool.
     * @param {MeshJob[]} jobs One import's jobs.
     * @param {RunMeshJob} runJob Executes one job on the calling thread.
     * @param {number} plannedWorkers Workers the pool set out to construct; none of them is used.
     * @param {unknown} constructError Value thrown by the Worker constructor.
     * @param {MeshLaneReportCallback|undefined} onLaneReport Optional lane report observer.
     * @returns {Promise<object[]>} Mesh job results in job order.
     * @throws {unknown} Rejects with the first job failure, unchanged.
     */
    static async #runWithoutWorkers(jobs, runJob, plannedWorkers, constructError, onLaneReport) {
        let callerJobs = 0
        let rejected = false
        let reason
        try {
            const results = await Promise.all(jobs.map((job) => runJob(job)))
            callerJobs = results.length
            return results
        } catch (error) {
            rejected = true
            reason = error
            throw error
        } finally {
            MeshJobDispatch.#sendReport(onLaneReport, () => ({
                jobCount: jobs.length,
                plannedWorkers,
                lostWorkers: plannedWorkers,
                workerJobs: 0,
                callerJobs,
                losses: [{ signal: 'construct', message: MeshJobDispatch.#failureText(constructError) }],
                failure: rejected ? MeshJobDispatch.#failureText(reason) : null
            }))
        }
    }

    /**
     * Delivers the lane report without letting the observer influence the import.
     * The report is assembled only for an existing observer and inside the guard, so that neither reading the
     * thrown values nor the observer itself can change the outcome of the dispatch.
     * @param {MeshLaneReportCallback|undefined} onLaneReport Candidate observer; anything but a function is ignored.
     * @param {() => MeshLaneReport} createReport Assembles the outcome of the settled dispatch; called at most once.
     * @returns {void}
     */
    static #sendReport(onLaneReport, createReport) {
        if (typeof onLaneReport !== 'function') {
            return
        }
        try {
            const outcome = onLaneReport(createReport())
            // An async observer fails by rejecting. Without a handler that rejection is reported to the host as
            // unhandled, which ends a Node process in its default mode.
            if (typeof outcome?.then === 'function') {
                outcome.then(undefined, () => {})
            }
        } catch {
            // Lane reports are observational and must not fail the import.
        }
    }

    /**
     * Reads the text of a thrown value for the lane report. It never throws: a value that cannot be converted to
     * a string yields a fixed text, so that the report is still delivered.
     * @param {unknown} error Rejection reason or thrown value.
     * @returns {string} The error's message, or the string form of any other value.
     */
    static #failureText(error) {
        try {
            return String(error instanceof Error ? error.message : error)
        } catch {
            return MeshJobDispatch.#UNREADABLE_FAILURE_MESSAGE
        }
    }

    /**
     * Finds independent occurrence groups whose messages would repeatedly clone the same complete edge-owner graph.
     * Structured cloning preserves its aliases when posting the groups together. Separate root scopes continue
     * to travel with their individual jobs so workers never receive unrelated owner graphs.
     * @param {MeshJob[]} jobs One import's ordered mesh jobs.
     * @param {number} laneCount Number of available execution lanes.
     * @returns {MeshJob[][]|null} Pending groups, or null when individual messages avoid the extra copies.
     */
    static #groupJobs(jobs, laneCount) {
        const owners = jobs[0]?.options?.meshingSettings?.edgeOwnerSamplingInputs
        if (jobs.length <= laneCount || !(owners instanceof Map) || owners.size === 0) {
            return null
        }

        const byFaces = new Map()
        for (const job of jobs) {
            if (job?.options?.meshingSettings?.edgeOwnerSamplingInputs !== owners || !Array.isArray(job.faces)) {
                return null
            }
            let group = byFaces.get(job.faces)
            if (!group) {
                group = []
                byFaces.set(job.faces, group)
            }
            group.push(job)
        }
        if (byFaces.size < laneCount) {
            return null
        }
        // Start the largest independent shapes first. Occurrences of one shape keep their original order.
        return Array.from(byFaces.values()).sort((left, right) => right[0].faces.length - left[0].faces.length)
    }

    /**
     * Resolves the temporary worker pool size.
     *
     * @param {WorkerPoolOptions} options Worker options; reads `workerCount` and `maxWorkerCount`.
     * @param {number} jobCount Number of pending jobs.
     * @returns {number} Worker count.
     */
    static #resolveWorkerCount(options, jobCount) {
        const hardwareCount =
            typeof globalThis.navigator?.hardwareConcurrency === 'number'
                ? globalThis.navigator.hardwareConcurrency
                : MeshJobDispatch.#DEFAULT_WORKER_COUNT
        const requestedCount = Math.floor(Number(options.workerCount ?? hardwareCount) || MeshJobDispatch.#DEFAULT_WORKER_COUNT)
        const maxWorkerCount = Math.floor(
            Number(options.maxWorkerCount ?? MeshJobDispatch.#DEFAULT_MAX_WORKER_COUNT) || MeshJobDispatch.#DEFAULT_MAX_WORKER_COUNT
        )
        return Math.max(1, Math.min(jobCount, requestedCount, maxWorkerCount))
    }

    /**
     * Terminates every worker in a pool.
     *
     * @param {Iterable<Worker>} workers Workers to stop.
     * @returns {void}
     */
    static #terminateWorkers(workers) {
        for (const worker of workers) {
            worker.terminate()
        }
    }
}
