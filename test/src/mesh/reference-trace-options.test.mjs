import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

test('reference topology diagnostics sample caller-selected pcurve parameters without changing imports', async () => {
    const importer = await require(referenceModulePath)({ print() {}, printErr() {} })
    const { bytes, faceId } = createPlanarWireFixture(
        [
            [0, 0, 0],
            [2, 0, 0],
            [2, 3, 0],
            [0, 3, 0]
        ],
        [[0, 1, 2, 3]]
    )
    const ordinary = importer.ReadStepFile(bytes, null)
    const pcurveParameters = [0, 0.13, 0.27]
    const result = importer.TraceStepTopology(bytes, { faceIds: [faceId], pcurveParameters })
    assert.equal(result.success, true)
    for (const edge of result.faces[0].wires[0].edges) {
        assert.deepEqual(
            edge.pcurveSamples.map((sample) => sample.parameter),
            pcurveParameters
        )
        assert.ok(edge.pcurveSamples.every((sample) => sample.uv.every(Number.isFinite)))
    }
    assert.deepEqual(importer.ReadStepFile(bytes, null), ordinary)
    for (const invalid of [[NaN], [Infinity], 'invalid', Array(4097).fill(0)]) {
        assert.equal(importer.TraceStepTopology(bytes, { faceIds: [faceId], pcurveParameters: invalid }).success, false)
    }
})

test('reference trace can omit per-node replay histories while retaining the final face mesh', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const bytes = buildMultiwireBsplineFixture()
    const result = importer.ReadStepFileWithTrace(bytes, null, {
        faceIds: [113],
        traceOnly: true,
        recordControlIterationTriangulations: false,
        recordControlNodeDecisions: false,
        recordSurfaceNodeReplay: false,
        recordFrontierNodeReplay: false
    })

    assert.equal(result.success, true)
    const face = result.trace.faces.find((entry) => entry.faceId === 113)
    assert.ok(face.points.length > 0)
    assert.ok(face.preControlTriangles.length > 0)
    assert.deepEqual(face.controlNodeDecisions, [])
    assert.deepEqual(face.controlIterationTriangulations, [])
    assert.deepEqual(face.surfaceNodeReplay, [])
    assert.deepEqual(face.frontierNodeReplay, [])
})

test('reference projection diagnostics use caller-selected points during STEP transfer', async () => {
    const messages = []
    const importer = await require(referenceModulePath)({ print: (message) => messages.push(message), printErr: () => {} })
    const bytes = buildMultiwireBsplineFixture()
    const result = importer.ReadStepFileWithTrace(bytes, null, {
        faceIds: [113],
        traceOnly: true,
        projectionPoints: importer
            .TraceStepTopology(bytes, { faceIds: [113] })
            .faces[0].wires.flatMap((wire) => wire.edges.flatMap((edge) => edge.vertices)),
        projectionPointTolerance: 1e-10
    })

    assert.equal(result.success, true)
    assert.ok(messages.some((message) => message.startsWith('VALUE_OF_UV_TRACE|setup|')))
    assert.ok(messages.some((message) => message.startsWith('PROJECT_CURVE_TRACE|get-line|')))
})

test('reference control tracing can select iteration snapshots without copying the mesh after every insertion', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const bytes = buildMultiwireBsplineFixture()
    const result = importer.ReadStepFileWithTrace(bytes, null, {
        faceIds: [113],
        traceOnly: true,
        controlIterationIds: [1],
        recordControlIterationReplay: false
    })

    const face = result.trace.faces.find((entry) => entry.faceId === 113)
    assert.deepEqual(
        face.controlIterationTriangulations.map((entry) => entry.iteration),
        [1]
    )
    assert.ok(face.controlIterationTriangulations[0].phases.length > 0)
    assert.deepEqual(face.controlIterationTriangulations[0].replaySteps, [])
    assert.ok(face.controlNodeDecisions.length > 0)
    assert.ok(face.controlNodeDecisions.every((entry) => entry.iteration === 1))
    assert.ok(face.points.length > 0)
})
