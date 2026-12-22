import { OccurrenceMeshJobs } from './node-jobs.mjs'

const workerScope = globalThis.self ?? globalThis
let loadedGroups = null
let reportGroupProgress = false

/**
 * Handles one mesh job message from the browser worker runner.
 *
 * @param {MessageEvent<object>} event Worker message.
 * @returns {void}
 */
function handleMessage(event) {
    const message = event.data ?? {}
    try {
        if (message.type === 'mesh-job-groups') {
            if (!Array.isArray(message.groups) || !message.groups.every(Array.isArray)) {
                throw new Error('Invalid mesh job groups.')
            }
            loadedGroups = message.groups
            reportGroupProgress = message.reportProgress === true
            workerScope.postMessage({ type: 'mesh-job-groups-ready' })
        } else if (message.type === 'mesh-job-group') {
            const group = loadedGroups?.[message.groupIndex]
            if (!Number.isInteger(message.groupIndex) || !group) {
                throw new Error('Unknown mesh job group.')
            }
            const results = group.map((job) => runJob(job, job.order, reportGroupProgress))
            workerScope.postMessage({ type: 'mesh-job-group-result', groupIndex: message.groupIndex, results })
        } else if (message.type === 'mesh-job') {
            const result = runJob(message.job, message.jobId, true)
            workerScope.postMessage({ type: 'result', jobId: message.jobId, result })
        }
    } catch (error) {
        workerScope.postMessage({
            type: 'error',
            jobId: message.jobId,
            message: error instanceof Error ? error.message : String(error)
        })
    }
}

/**
 * Samples one occurrence with its own evaluation scope and optional per-face progress.
 * @param {object} job Complete mesh job.
 * @param {number} jobId Original job identifier.
 * @param {boolean} reportProgress Whether the caller consumes face notifications.
 * @returns {object} Complete mesh result.
 */
function runJob(job, jobId, reportProgress) {
    const progress = reportProgress
        ? {
            /**
             * Computes complete face for mesh worker.
             * @param {object} face Transferred face or face occurrence being processed with `id`.
             * @returns {void}
             */
            completeFace: (face) => workerScope.postMessage({ type: 'progress', jobId, faceId: face?.id ?? null }) }
        : null
    return OccurrenceMeshJobs.buildResult(job, progress)
}

workerScope.addEventListener?.('message', handleMessage)
