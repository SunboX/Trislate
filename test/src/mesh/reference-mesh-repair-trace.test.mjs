import { startsWithEvent } from '../helpers/diagnostic-output.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

test('reference mesh-repair endpoint checkpoints select requested faces without changing meshes', async () => {
    const messages = []
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: (message) => messages.push(message),
        printErr: () => {}
    })
    const { bytes, faceId } = createPlanarWireFixture(
        [
            [-2, -1, 0],
            [3, -1, 0],
            [3, 2, 0],
            [-2, 2, 0]
        ],
        [[0, 1, 2, 3]]
    )
    const options = { faceIds: [faceId], traceFullShape: true, traceOnly: true }
    const ordinary = reference.ReadStepFileWithTrace(bytes, null, options)
    assert.equal(ordinary.success, true)
    assert.ok(messages.every((message) => !startsWithEvent(message, 'MODEL_HEALER|')))
    messages.length = 0
    const traced = reference.ReadStepFileWithTrace(bytes, null, { ...options, recordShapeHealing: true })
    assert.equal(traced.success, true)
    const checkpoints = messages
        .filter((message) => startsWithEvent(message, 'MODEL_HEALER|'))
        .map((message) => JSON.parse(message.slice(message.indexOf('|') + 1)))
    assert.equal(checkpoints.length, 5)
    assert.deepEqual(
        checkpoints.map((checkpoint) => checkpoint.completedEdge),
        [-1, 0, 1, 2, 3]
    )
    assert.ok(checkpoints.every((checkpoint) => checkpoint.faceId === faceId && checkpoint.edges.length === 4))
    assert.deepEqual(
        traced.trace.faces.map((face) => [face.points, face.triangles]),
        ordinary.trace.faces.map((face) => [face.points, face.triangles])
    )
    messages.length = 0
    reference.ReadStepFile(bytes, null)
    assert.ok(messages.every((message) => !startsWithEvent(message, 'MODEL_HEALER|')))
})

test('reference edge-amplification checkpoints retain working refinement budgets without changing meshes', async () => {
    const { buildNarrowPlanarAnnulusFixture } = await import('../helpers/narrow-planar-annulus-fixture.mjs')
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    const bytes = buildNarrowPlanarAnnulusFixture({ radius: 8.3, gap: 0.018, phase: 0.13 })
    const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.166, angularDeflection: 1 }
    const options = {
        traceOnly: true,
        traceFullShape: true,
        recordOriginalMeshingPass: true,
        recordOutputFaces: true,
        recordControlIterationReplay: false,
        recordControlIterationTriangulations: false,
        recordSurfaceNodeReplay: false,
        recordFrontierNodeReplay: false
    }
    const ordinary = reference.ReadStepFileWithTrace(bytes, parameters, options)
    const traced = reference.ReadStepFileWithTrace(bytes, parameters, { ...options, recordEdgeAmplification: true })
    assert.equal(ordinary.success, true)
    assert.equal(traced.success, true)
    assert.deepEqual(
        traced.trace.outputFaces.map((face) => [face.points, face.uvNodes, face.triangles, face.localNormals]),
        ordinary.trace.outputFaces.map((face) => [face.points, face.uvNodes, face.triangles, face.localNormals])
    )
    assert.ok(
        traced.trace.edges.some((edge) => {
            const initial = ordinary.trace.edges.find((candidate) => candidate.edgeId === edge.edgeId)
            return initial && edge.preciseLinearDeflection < initial.preciseLinearDeflection
        })
    )
})
