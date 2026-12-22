/**
 * @typedef {{order: number, faces: object[], options?: {meshingSettings?: {edgeOwnerSamplingInputs?: Map<unknown, unknown>}}}} MeshJob
 * @typedef {(job: MeshJob) => object|Promise<object>} RunMeshJob
 * @typedef {{reportFaceComplete?: (face: {id: number|null}) => void}} MeshProgressContext
 */

/**
 * Why worker lanes of one dispatch were given up.
 * @typedef {object} MeshLaneLoss
 * @property {'construct'|'start'} signal `construct`: the Worker constructor threw, so the whole pool was abandoned and this
 * single record stands for every planned worker. `start`: one worker fired `error` before it delivered any message.
 * @property {string} message Text of the thrown value or of the `error` event. A script that cannot be fetched or started
 * fires an event without a message; the record then carries a fixed text.
 */

/**
 * Outcome of one browser worker dispatch, delivered once to `parallelMesh.onLaneReport` when the dispatch settles.
 * @typedef {object} MeshLaneReport
 * @property {number} jobCount Mesh jobs of the import.
 * @property {number} plannedWorkers Worker lanes the dispatch set out to use. The caller lane is not counted.
 * @property {number} lostWorkers Planned worker lanes that were given up: each lane that fired `error` before it delivered any
 * message, whether its script never started or threw first, or every planned lane when the Worker constructor threw. When it
 * equals `plannedWorkers`, no worker lane contributed and the calling thread did all the work.
 * @property {number} workerJobs Job results accepted from worker lanes.
 * @property {number} callerJobs Job results accepted from the calling thread. `workerJobs + callerJobs` equals `jobCount`
 * when the dispatch resolves and is smaller when it rejects.
 * @property {MeshLaneLoss[]} losses Loss records in the order the losses were observed.
 * @property {string|null} failure Text of the rejection reason when the dispatch rejects, `null` when it resolves: the message
 * of an Error, the string form of any other value, or a fixed text for a value that has no string form.
 */

/**
 * Receives the lane report. It is observational: nothing it returns is used, and neither an exception it throws nor the
 * rejection of a promise it returns reaches the import or surfaces as an unhandled rejection.
 * @typedef {(report: MeshLaneReport) => void|Promise<void>} MeshLaneReportCallback
 */

/**
 * Bookkeeping of one live worker lane.
 * @typedef {object} MeshWorkerLane
 * @property {number} workIndex Job index (individual protocol) or group index (group protocol) in flight, -1 when the lane holds none.
 * @property {boolean} responded Whether the lane has delivered a message of any type, which proves that its script runs.
 * @property {boolean} ready Whether the bundled worker acknowledged the group payload. Stays false in the individual protocol.
 */

/**
 * @typedef {{includeCaller: boolean, reportProgress: boolean, onLaneReport?: MeshLaneReportCallback}} DispatchOptions
 * @typedef {DispatchOptions & {WorkerConstructor: typeof Worker, workerUrl: URL|string, bundledWorker: boolean, maxWorkerCount?: number, workerCount?: number}} WorkerPoolOptions
 */

export {}
