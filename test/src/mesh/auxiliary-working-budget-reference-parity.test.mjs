import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})
const distPromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const variant of ['auxiliary geometry', 'repeated placed instances']) {
    test(`a free shape with ${variant} retains its representation-local mesh budget`, async () => {
        const points = [[0, 0, 0], [0.37, 0, 0], [0.37, 0.21, 0], [0, 0.21, 0]]
        const loops = [[0, 1, 2, 3]]
        const local = createPlanarWireFixture(points, loops)
        const complete = variant === 'auxiliary geometry'
            ? createPlanarWireFixture(points, loops, { auxiliaryCurves: [{ type: 'point', origin: [7.1, -2.3, 0.6] }] }).bytes
            : buildRepeatedStepInstanceFixture(local.bytes, [
                  { origin: [-13, 2, 1], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
                  { origin: [7, 4, -1], zAxis: [0, 0, 1], xAxis: [0, 1, 0] }
              ])
        const referenceBuild = await referencePromise
        const trace = { traceOnly: true, traceFullShape: true, recordOriginalMeshingPass: true }
        const localBudget = referenceBuild.ReadStepFileWithTrace(local.bytes, null, trace).trace.meshingSettings
        const freeShapeBudget = referenceBuild.ReadStepFileWithTrace(complete, null, trace).trace.meshingSettings
        assert.ok(localBudget.averageBoundingBoxSize < 1)
        assert.ok(freeShapeBudget.averageBoundingBoxSize > 1)
        const budgets = []
        const result = await ReadStepFile(complete, null, {
            parallelMesh: {
                /** Captures both scalar budgets as they reach the sampling job. */
                async runMeshJobs(jobs, run) {
                    budgets.push(...jobs.map((job) => job.options.meshingSettings))
                    return Promise.all(jobs.map(run))
                }
            }
        })
        assert.ok(budgets.length)
        for (const settings of budgets) {
            assert.equal(settings.topologyLinearDeflection, localBudget.linearDeflection)
            assert.equal(settings.topologyAverageBoundingBoxSize, localBudget.averageBoundingBoxSize)
            assert.equal(settings.topologyBoundingBoxGap, localBudget.boundingBoxGap)
            assert.equal(settings.occurrenceLinearDeflection, freeShapeBudget.linearDeflection)
            assert.equal(settings.occurrenceAverageBoundingBoxSize, freeShapeBudget.averageBoundingBoxSize)
            assert.equal(settings.documentAverageBoundingBoxSize, 1)
        }
        assert.deepEqual(result, (await distPromise).ReadStepFile(complete, null))
    })
}

for (const auxiliary of [
    { type: 'line', origin: [-7.13, 2.71, 0.83], direction: [0.3, 0.8, -0.2], magnitude: 4.7, domain: [-0.23, 0.67] },
    { type: 'circle', origin: [2.71, -3.13, 0.83], radius: 4.7, normal: [0.3, 0.8, 1], xAxis: [1, -0.2, 0.3] },
    { type: 'ellipse', origin: [-2.71, 3.13, 0.83], majorRadius: 4.7, minorRadius: 2.3, normal: [0.3, -0.8, 1], xAxis: [1, 0.2, 0.3] },
    { type: 'point', origin: [-7.13, 2.71, 0.83] },
    {
        type: 'bspline_curve',
        origin: [0, 0, 0],
        controlPoints: [
            [-3.13, 0.7, 0.83],
            [2.3, 4.7, -1.2],
            [5.2, -0.8, 1.7]
        ]
    }
]) {
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        test(`auxiliary ${auxiliary.type} retains the exact reference working box in ${linearUnit}`, async () => {
            const { bytes, faceId } = createPlanarWireFixture(
                [
                    [0, 0, 0],
                    [1, 0, 0],
                    [1, 1, 0],
                    [0, 1, 0]
                ],
                [[0, 1, 2, 3]],
                {
                    millimetersPerUnit: 25.4,
                    auxiliaryCurves: [auxiliary]
                }
            )
            const parameters = { linearUnit }
            const reference = (await referencePromise).ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [faceId],
                traceOnly: true,
                recordOriginalMeshingPass: true
            })
            assert.equal(reference.success, true)
            const budgets = []
            const actual = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /** Captures the normal occurrence budget while preserving the real mesh pipeline. */
                    async runMeshJobs(jobs, run) {
                        budgets.push(...jobs.map((job) => job.options.meshingSettings.workingLinearDeflection))
                        return Promise.all(jobs.map(run))
                    }
                }
            })
            for (const budget of budgets) assert.equal(budget, reference.trace.meshingSettings.linearDeflection)
            const comparison = compareReferenceResults(actual, (await distPromise).ReadStepFile(bytes, parameters))
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
        })
    }
}
