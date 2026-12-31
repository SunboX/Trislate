import test from 'node:test'
import assert from 'node:assert/strict'
import { BoxDocument, buildBoxFixture } from '../../helpers/box.mjs'
import { buildBoxAssembly } from '../../helpers/box-assembly.mjs'

test('exports StepImporter and ReadStepFile from src', async () => {
    const mod = await import('../../../src/index.mjs')
    assert.equal(typeof mod.StepImporter, 'function')
    assert.equal(typeof mod.ReadStepFile, 'function')

    const readStepResult = await mod.ReadStepFile(new Uint8Array(), null)
    assert.deepEqual(readStepResult, { success: false })

    const importer = new mod.StepImporter()
    const delegatedResult = await importer.read(new Uint8Array(), null)
    assert.deepEqual(delegatedResult, { success: false })
})

test('ReadStepFile imports a compact component with two colored terminals', async () => {
    const mod = await import('../../../src/index.mjs')
    const bytes = buildBoxAssembly({
        unit: 'millimeter',
        groups: [
            { name: 'Core', size: [2, 1.3, 0.6], count: 1, positions: [[0, 0, 0]] },
            {
                name: 'End',
                size: [0.2, 1.3, 0.6],
                count: 1,
                positions: [
                    [-0.2, 0, 0],
                    [2, 0, 0]
                ]
            }
        ]
    })

    const result = await mod.ReadStepFile(bytes, null)

    assert.equal(result?.success, true)
    assert.equal(result.meshes.length, 3)
    assert.deepEqual(
        result.meshes.map((mesh) => mesh.name),
        ['Core', 'End', 'End']
    )
    assert.deepEqual(result.meshes[1].color, [0, 0, 1])
    assert.equal(typeof result?.root, 'object')
    assert.ok((result?.root?.children?.length ?? 0) > 0)
})

for (const linked of [false, true]) {
    test(`compound solids keep their own colors across presentation record order (linked representation: ${linked})`, async () => {
        const { ReadStepFile } = await import('../../../src/index.mjs')
        const doc = new BoxDocument()
        const context = doc.context()
        const first = doc.box(context, { color: [1, 0, 0], faceColors: { 0: [1, 1, 0] } })
        const second = doc.box(context, { origin: [14, 0, 0], color: [0, 1, 0] })
        const body = doc.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${first},${second}),${context})`)
        if (linked) {
            const root = doc.add(`SHAPE_REPRESENTATION('',(${doc.frame([0, 0, 0])}),${context})`)
            doc.add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${root},${body})`)
            doc.product('Group', root)
        } else {
            doc.product('Group', body)
        }
        const style = doc.style(body, [0, 0, 1])
        const presentation = doc.add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${style}),${context})`)

        // Move only the presentation container before its style. All STEP references stay identical.
        const bytes = doc.bytes()
        const rows = new TextDecoder().decode(bytes).split('\n')
        const a = rows.findIndex((row) => row.startsWith(style + '='))
        const b = rows.findIndex((row) => row.startsWith(presentation + '='))
        const container = rows.splice(b, 1)[0]
        rows.splice(a, 0, container)
        const original = await ReadStepFile(bytes, null)
        const forward = await ReadStepFile(new TextEncoder().encode(rows.join('\n')), null)
        assert.deepEqual(original.meshes.map((mesh) => mesh.color), [[1, 0, 0], [0, 1, 0]])
        assert.deepEqual(original.meshes[0].brep_faces[0].color, [1, 1, 0])
        assert.deepEqual(forward.meshes, original.meshes)
    })
}

test('ReadStepFile reports coarse import progress when a callback is provided', async () => {
    const mod = await import('../../../src/index.mjs')
    const bytes = buildBoxFixture()
    const events = []

    const result = await mod.ReadStepFile(bytes, null, {
        onProgress: (event) => events.push(event)
    })

    assert.equal(result?.success, true)
    assert.ok(events.some((event) => event.stage === 'parse' && event.state === 'start'))
    assert.ok(events.some((event) => event.stage === 'mesh' && event.state === 'progress' && event.totalFaces > 0))
    assert.ok(events.some((event) => event.stage === 'serialize' && event.state === 'finish'))
})

test('ReadStepFile can route mesh groups through an opt-in async runner', async () => {
    const mod = await import('../../../src/index.mjs')
    const bytes = buildBoxAssembly({ separate: true })
    const serialResult = await mod.ReadStepFile(bytes, null)
    const runnerJobOrders = []

    const parallelResult = await mod.ReadStepFile(bytes, null, {
        parallelMesh: {
            /**
             * Runs genuine mesh jobs in reverse dispatch order.
             * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs in document order.
             * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} runJob Default sampler.
             * @returns {Promise<object[]>} Completed jobs in reverse order.
             */
            runMeshJobs: async (jobs, runJob) => {
                runnerJobOrders.push(jobs.map((job) => job.order))
                const results = []
                for (const job of jobs.slice().reverse()) {
                    results.push(await runJob(job))
                }
                return results
            }
        }
    })

    assert.equal(parallelResult?.success, true)
    assert.ok(runnerJobOrders.some((orders) => orders.length > 1))
    assert.deepEqual(parallelResult, serialResult)
})

test('ReadStepFile can construct browser mesh workers with structured-clone-safe jobs', async () => {
    const mod = await import('../../../src/index.mjs')
    const bytes = buildBoxAssembly({
        groups: [
            {
                name: 'Link',
                count: 1,
                positions: [
                    [0, 0, 0],
                    [4, 0, 0]
                ]
            }
        ]
    })
    const serialResult = await mod.ReadStepFile(bytes, null)
    const originalWorker = globalThis.Worker
    const laneReports = []

    class FakeWorker {
        static instances = []

        /**
         * Records how the importer constructs its mesh workers.
         * @param {URL|string} url Worker script location.
         * @param {{type?: string}} options Worker options.
         */
        constructor(url, options) {
            this.url = String(url)
            this.options = options
            this.terminated = false
            FakeWorker.instances.push(this)
        }

        /**
         * Runs the structured clone of one mesh job with the real sampler. An exception reaches `onerror`.
         * @param {{job: object}} message Posted `mesh-job` message.
         * @returns {void}
         */
        postMessage(message) {
            const clonedMessage = structuredClone(message)
            queueMicrotask(async () => {
                try {
                    const { OccurrenceMeshJobs } = await import('../../../src/mesh/jobs/node-jobs.mjs')
                    const result = OccurrenceMeshJobs.buildResult(clonedMessage.job, {
                        /**
                         * Forwards a completed face as a worker progress message.
                         * @param {{id?: number}|null} face Completed face.
                         * @returns {void}
                         */
                        completeFace: (face) =>
                            this.onmessage?.({
                                data: {
                                    type: 'progress',
                                    faceId: face?.id ?? null
                                }
                            })
                    })
                    this.onmessage?.({
                        data: {
                            type: 'result',
                            result
                        }
                    })
                } catch (error) {
                    this.onerror?.(error)
                }
            })
        }

        /**
         * Records disposal of the worker.
         * @returns {void}
         */
        terminate() {
            this.terminated = true
        }
    }

    globalThis.Worker = FakeWorker
    try {
        const workerResult = await mod.ReadStepFile(bytes, null, {
            parallelMesh: {
                workerCount: 2,
                /**
                 * Collects the lane report of the mesh dispatch.
                 * @param {import('../../../src/mesh/jobs/types.mjs').MeshLaneReport} report Outcome of the dispatch.
                 * @returns {void}
                 */
                onLaneReport: (report) => {
                    laneReports.push(report)
                }
            }
        })

        assert.equal(workerResult?.success, true)
        assert.ok(FakeWorker.instances.length > 0)
        assert.ok(FakeWorker.instances.every((worker) => worker.options?.type === 'module'))
        assert.ok(FakeWorker.instances.every((worker) => worker.terminated))
        assert.deepEqual(workerResult, serialResult)
        // This fake routes a job exception to `onerror`. Before any message that only retires the lane, and the
        // caller would then mesh its own uncloned jobs: the result alone no longer proves that the clones work.
        assert.equal(laneReports.length, 1)
        assert.equal(laneReports[0].plannedWorkers, FakeWorker.instances.length)
        assert.equal(laneReports[0].lostWorkers, 0)
        assert.equal(laneReports[0].callerJobs, 0)
        assert.equal(laneReports[0].workerJobs, laneReports[0].jobCount)
        assert.equal(laneReports[0].failure, null)
    } finally {
        if (originalWorker) {
            globalThis.Worker = originalWorker
        } else {
            delete globalThis.Worker
        }
    }
})

test('ReadStepFile meshes on the calling thread when no browser mesh worker can start', async () => {
    const mod = await import('../../../src/index.mjs')
    const bytes = buildBoxAssembly({ separate: true })
    const serialResult = await mod.ReadStepFile(bytes, null)
    const originalWorker = globalThis.Worker
    const laneReports = []

    class UnstartableWorker {
        static instances = []

        /**
         * Constructs normally, like a nested worker whose script the embedder then refuses to start: a later task
         * fires a plain `error` event without a message at the Worker object.
         */
        constructor() {
            this.terminated = 0
            this.onerror = null
            UnstartableWorker.instances.push(this)
            setTimeout(() => this.onerror?.(new Event('error')), 1)
        }

        /**
         * Accepts the structured clone of a message and never answers it.
         * @param {object} message Protocol message from the mesh dispatch.
         * @returns {void}
         */
        postMessage(message) {
            structuredClone(message)
        }

        /**
         * Counts disposal of the worker.
         * @returns {void}
         */
        terminate() {
            this.terminated += 1
        }
    }

    globalThis.Worker = UnstartableWorker
    try {
        const result = await mod.ReadStepFile(bytes, null, {
            parallelMesh: {
                workerCount: 4,
                /**
                 * Collects the lane report of the mesh dispatch.
                 * @param {import('../../../src/mesh/jobs/types.mjs').MeshLaneReport} report Outcome of the dispatch.
                 * @returns {void}
                 */
                onLaneReport: (report) => {
                    laneReports.push(report)
                }
            }
        })

        assert.equal(result?.success, true)
        assert.deepEqual(result, serialResult)
        assert.ok(UnstartableWorker.instances.length > 1)
        assert.ok(UnstartableWorker.instances.every((worker) => worker.terminated === 1))
        assert.equal(laneReports.length, 1)
        const [report] = laneReports
        assert.ok(report.jobCount > 1)
        assert.equal(report.plannedWorkers, UnstartableWorker.instances.length)
        assert.equal(report.lostWorkers, report.plannedWorkers)
        assert.equal(report.workerJobs, 0)
        assert.equal(report.callerJobs, report.jobCount)
        assert.equal(report.failure, null)
        assert.deepEqual(
            report.losses,
            UnstartableWorker.instances.map(() => ({ signal: 'start', message: 'Mesh worker could not start.' }))
        )
    } finally {
        if (originalWorker) {
            globalThis.Worker = originalWorker
        } else {
            delete globalThis.Worker
        }
    }
})

test('src profiling summary counts serialized meshes and geometry arrays', async () => {
    const { summarizeImportResult } = await import('../../../tools/profile-src-import.mjs')
    const summary = summarizeImportResult(
        {
            success: true,
            root: {
                meshes: [],
                children: [
                    {
                        meshes: [0],
                        children: []
                    }
                ]
            },
            meshes: [
                {
                    attributes: {
                        position: {
                            array: [0, 0, 0, 1, 0, 0, 1, 1, 0]
                        }
                    },
                    index: {
                        array: [0, 1, 2]
                    }
                },
                {
                    attributes: {
                        position: {
                            array: [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]
                        }
                    },
                    index: {
                        array: [0, 1, 2, 0, 2, 3]
                    }
                }
            ]
        },
        { elapsed: 42, progressEventCount: 5 }
    )

    assert.deepEqual(summary, {
        success: true,
        digest: '',
        elapsed: 42,
        meshCount: 2,
        triangleCount: 3,
        vertexCount: 7,
        progressEventCount: 5
    })
})
