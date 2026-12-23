import { CandidateTriangleWalk } from '../../../src/mesh/sampler/bspline/refinement/candidate-walk.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { PackedMap } from '../../../src/mesh/sampler/bspline/polygons/packed-tables.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const shipping = require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

test('periodic extrusion control visits every physical triangle in original reference domain order', async (t) => {
    const reference = await diagnostic
    const previousIds = process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS
    const previousResult = globalThis.__periodicAnalyticExtrusionReplayDebugResult
    t.mock.method(console, 'error', () => {})
    try {
        for (const [faceSameSense, linearUnit, linearDeflection, angularDeflection] of [
            [true, 'millimeter', 0.14, 0.83],
            [false, 'inch', 0.08 / 25.4, 0.68]
        ]) {
            const bytes = buildPeriodicNotchedExtrusionFixture({ faceSameSense })
            const document = parseStep(new TextDecoder().decode(bytes))
            const faceId = [...document.entities.values()].find((entity) => entity.name === 'ADVANCED_FACE').id
            const parameters = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection }
            const trace = reference.ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [faceId],
                traceFullShape: true,
                traceOnly: true,
                recordOriginalMeshingPass: true,
                recordControlNodeDecisions: true,
                recordControlIterationReplay: false,
                recordControlIterationTriangulations: false,
                recordFrontierNodeReplay: false,
                recordSurfaceNodeReplay: false
            })
            assert.equal(trace.success, true)
            const expected = trace.trace.faces.find((face) => face.faceId === faceId).controlNodeDecisions
            assert.ok(expected.some((decision) => decision.iteration > 1))
            process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS = String(faceId)
            delete globalThis.__periodicAnalyticExtrusionReplayDebugResult
            const result = await ReadStepFile(bytes, parameters)
            assert.deepEqual(result, (await shipping).ReadStepFile(bytes, parameters))
            const actual = globalThis.__periodicAnalyticExtrusionReplayDebugResult.triangulation.controlNodeDecisions
            assert.equal(actual.length, expected.length)
            for (const [index, decision] of actual.entries()) {
                for (const key of ['iteration', 'source', 'outcome', 'uv', 'supportUvs', 'supportPoints', 'point', 'squareDeflection', 'squareThreshold']) {
                    if (Object.hasOwn(decision, key)) assert.deepEqual(decision[key], expected[index][key], `decision ${index} ${key}`)
                }
            }
        }
    } finally {
        if (previousIds === undefined) delete process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS
        else process.env.TRACE_CAD_PERIODIC_ANALYTIC_EXTRUSION_FACE_IDS = previousIds
        if (previousResult === undefined) delete globalThis.__periodicAnalyticExtrusionReplayDebugResult
        else globalThis.__periodicAnalyticExtrusionReplayDebugResult = previousResult
    }
})

test('a reordered or filtered diagnostic view follows its own packed element history', async () => {
    const reference = await diagnostic
    const sourceIds = [1, 32, 3232, 3264, 6464]
    const operations = sourceIds.map((value) => ({ operation: 'add', value }))
    const original = new PackedMap(sourceIds.map((id) => [id, true]))
    const fork = original.clone()
    fork.delete(3232)
    fork.set(9696, true)
    const forkOperations = [...operations, { operation: 'remove', value: 3232 }, { operation: 'add', value: 9696 }]
    for (const [domain, input, steps] of [[original, sourceIds.toReversed(), operations], [fork, [6464, 9696, 1], forkOperations]]) {
        const view = { triangleOrders: input, indices: input.flatMap((_, index) => [index, index + 1, index + 2]), replayState: { triangles: domain } }
        const saved = structuredClone(view.indices)
        const offsets = CandidateTriangleWalk.offsets(view, 2, 'ordered_replay')
        const referenceOrder = reference.TracePackedIntegerMap(steps).order.filter((id) => input.includes(id))
        assert.deepEqual(offsets.map((offset) => input[offset / 3]), referenceOrder)
        assert.deepEqual(view.indices, saved)
    }
})
