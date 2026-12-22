import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

test('reference diagnostics are request-scoped for arbitrary STEP geometry and preserve import output', async () => {
    const messages = []
    const importer = await require(referenceModulePath)({
        print: (message) => messages.push(message),
        printErr: (message) => messages.push(message)
    })
    const { bytes, faceId } = createPlanarWireFixture(
        [[-2.3, -1.7, 0], [1.4, -1.7, 0], [2.1, 0.9, 0], [0.2, 2.8, 0], [-2.3, 0.8, 0]],
        [[0, 1, 2, 3, 4]]
    )
    const ordinary = importer.ReadStepFile(bytes, null)
    assert.equal(ordinary.success, true)
    assert.deepEqual(messages, [])
    const topology = importer.TraceStepTopology(bytes, { faceIds: [faceId] })
    assert.deepEqual(messages, [])
    const traced = importer.TraceStepTopology(bytes, { faceIds: [faceId], traceHealing: true })
    assert.deepEqual(traced, topology)
    assert.ok(messages.some((message) => message.startsWith('TARGET_STEP_POINT|')))
    assert.ok(messages.some((message) => message.startsWith('TARGET_STEP_DIRECTION|')))
    messages.length = 0
    assert.deepEqual(importer.ReadStepFile(bytes, null), ordinary)
    assert.deepEqual(messages, [])
})

test('reference surface cache diagnostics follow an explicit request at arbitrary parameters', async () => {
    const messages = []
    const importer = await require(referenceModulePath)({
        print: (message) => messages.push(message),
        printErr: (message) => messages.push(message)
    })
    const input = {
        surface: {
            uDegree: 1,
            vDegree: 1,
            uKnots: [0, 1],
            vKnots: [0, 1],
            uMultiplicities: [2, 2],
            vMultiplicities: [2, 2],
            controlPoints: [[[0, 0, 0], [0, 2, 0]], [[3, 0, 0], [3, 2, 0]]],
            weights: [[1, 2], [3, 4]]
        },
        point: [1.31, 0.81, 0.17],
        seedUv: [0.47, 0.39],
        precision: 1e-7
    }
    const ordinary = importer.TraceBSplineSurfaceNewton(input)
    assert.equal(ordinary.success, true)
    assert.deepEqual(messages, [])
    const traced = importer.TraceBSplineSurfaceNewton({ ...input, traceSteps: true })
    assert.deepEqual(traced, ordinary)
    assert.ok(messages.some((message) => message.startsWith('TARGET_SURFACE_D2_CACHE|')))
    messages.length = 0
    assert.deepEqual(importer.TraceBSplineSurfaceNewton(input), ordinary)
    assert.deepEqual(messages, [])
})
