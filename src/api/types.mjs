/** @import { MeshJob, MeshLaneReportCallback, MeshProgressContext, RunMeshJob } from '../mesh/jobs/types.mjs' */

/**
 * @typedef {object} ImportNode
 * @property {string} name Display name of a part, assembly, or occurrence.
 * @property {number[]} meshes Indices into the result's flat mesh array.
 * @property {ImportNode[]} children Nested occurrences in output order.
 */

/**
 * @typedef {object} ImportMesh
 * @property {string} name Mesh display name.
 * @property {{position: {array: number[]}, normal?: {array: number[]}, surfaceNormal?: {array: number[]}}} attributes Flat XYZ triplets.
 * @property {{array: number[]}} index Flat zero-based triangle vertex indices.
 * @property {number[]} [color] Default mesh RGB color, when present.
 * @property {{first: number, last: number, color: number[]|null}[]} brep_faces Source face ranges indexed by triangle.
 */

/**
 * @typedef {{success: false, error?: string}|{success: true, root: ImportNode, meshes: ImportMesh[], lines?: object[], diagnostics?: object[]}} ImportResult
 */

/**
 * Name of a supported file format, independent of its spelling in a file name.
 * @typedef {'step'|'iges'|'brep'|'vrml'} ModelFormat
 */

/**
 * Reader of one format. Its arguments are those of `ReadFile` after the format. The VRML reader ignores the options.
 * @typedef {(buffer: string|ArrayBuffer|ArrayBufferView, params?: object|null, options?: StepReadOptions|null) => Promise<ImportResult>|ImportResult} FormatReader
 */

/**
 * Settings of the opt-in parallel mesh stage. Passing `true` instead selects the defaults of every field.
 * @typedef {object} ParallelMeshOptions
 * @property {number} [workerCount] Requested number of lanes. Defaults to `navigator.hardwareConcurrency`, or 2 where that is
 * unavailable. The pool never uses more lanes than `maxWorkerCount` or than there are mesh jobs.
 * @property {number} [maxWorkerCount] Upper bound of the lane count. Defaults to 4.
 * @property {boolean} [includeCaller] Counts the calling thread as one lane, so one worker fewer is constructed. Defaults to false.
 * Independent of this setting the calling thread meshes the jobs once every worker lane was given up, which happens to a
 * lane that fires `error` before it delivers any message.
 * @property {typeof Worker} [Worker] Worker constructor. Defaults to `globalThis.Worker`; without one the import stays serial.
 * A custom constructor receives one `mesh-job` message per job.
 * @property {URL|string} [workerUrl] Module worker script. Defaults to the bundled `mesh-worker.mjs`. A custom script receives
 * one `mesh-job` message per job.
 * @property {(jobs: MeshJob[], runJob: RunMeshJob, context: MeshProgressContext) => Promise<object[]>|object[]} [runMeshJobs]
 * Replaces the worker pool. It receives the ordered jobs and must return one result per job in any order, produced by `runJob`
 * or by an equivalent sampler. The other fields are ignored and no lane report is sent.
 * @property {MeshLaneReportCallback} [onLaneReport] Observes how the worker pool fared: called once per import when the mesh
 * dispatch settles, including when it fails. Not called when the import has no mesh jobs or no Worker constructor exists.
 * The import result does not depend on it. A report whose `lostWorkers` equals `plannedWorkers` means that no worker lane
 * contributed and the calling thread meshed every job through the parallel job path. That import is correct but slower than
 * one without `parallelMesh` (about 1.2 to 1.6 times the serial duration in Node measurements), because parallel jobs carry
 * their own inputs and the messages posted to the lost workers were cloned for nothing. A caller that receives such a report
 * should omit `parallelMesh` for further imports in that environment.
 */

/**
 * Progress of a STEP import. The shares of the stages and of the steps inside of the mesh stage follow the time that they take
 * with typical component models, so that `progress` grows about evenly. It never decreases.
 * @typedef {object} ImportProgress
 * @property {'decode'|'parse'|'link'|'semantic'|'mesh'|'serialize'|'cache'} stage Stage of the import, or `cache` when the browser
 * cache already had the result.
 * @property {'start'|'progress'|'finish'} state Whether the stage begins, continues or is over.
 * @property {number} progress Share of the whole import that is done, from 0 to 1.
 * @property {string} message Short English description of the current step.
 * @property {number} [completedFaces] Faces with a finished mesh, counted for every occurrence of a part. Further occurrences take
 * no time in a serial import and do not move `progress`.
 * @property {number} [totalFaces] All faces that get a mesh. Known once the topology of the file is complete.
 */

/**
 * @typedef {object} StepReadOptions
 * @property {(progress: ImportProgress) => void} [onProgress] Receives the progress of the import. During the mesh stage, which
 * takes most of the time, it is called about every 50 ms.
 * @property {boolean} [recover] Enables STEP syntax recovery. Defaults to true.
 * @property {boolean} [includeWires] Exports standalone curves in the result's lines array.
 * @property {boolean} [includeSurfaceNormals] Adds oriented CAD surface normals alongside the triangulation normals.
 * @property {boolean} [includeOpenShellFlags] Marks meshes that originated from a STEP OPEN_SHELL.
 * @property {boolean|ParallelMeshOptions} [parallelMesh] Meshes occurrences on browser workers. Absent or false keeps the serial path.
 */

export {}
