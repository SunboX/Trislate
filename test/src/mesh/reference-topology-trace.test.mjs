import { buildBoxFixture } from '../../helpers/box.mjs'
import { startsWithEvent, geometryKind } from '../helpers/diagnostic-output.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

/**
 * Generates two separated finite regions on one STEP planar support.
 * @returns {{bytes:Uint8Array,faceId:number}} Generated document and the common planar face.
 */
function disjointPlanarRegions() {
    return createPlanarWireFixture(
        [
            [0, 0, 0],
            [2, 0, 0],
            [1, 2, 0],
            [4, 0, 0],
            [6, 0, 0],
            [5, 2, 0]
        ],
        [
            [0, 1, 2],
            [3, 4, 5]
        ]
    )
}

test('reference topology diagnostics retain generated connector B-spline coefficients', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const result = importer.TraceStepTopology(buildSplitMeridianTorusFixture(), { faceIds: [12] })
    assert.equal(result.success, true)
    const connectors = result.faces[0].wires.flatMap((wire) => wire.edges).filter((edge) => geometryKind(edge.curveType) === 'BSplineCurve')
    assert.equal(connectors.length, 2)
    for (const edge of connectors) {
        const curve = edge.localBspline
        assert.ok(curve)
        assert.equal(curve.degree, 8)
        assert.equal(curve.controlPoints.length, 9)
        assert.deepEqual(curve.knots, [edge.firstParameter, edge.lastParameter])
        assert.deepEqual(curve.multiplicities, [9, 9])
        assert.equal(curve.periodic, false)
        assert.ok(curve.controlPoints.every((point) => point.length === 3 && point.every(Number.isFinite)))
        assert.ok(curve.weights.every((weight) => weight === 1))
    }
    assert.deepEqual(connectors[0].localBspline, connectors[1].localBspline)
})

test('reference selected-wire classification is opt-in and reports actual classifier states', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const { bytes, faceId } = createPlanarWireFixture(
        [
            [0, 0, 0],
            [3, 0, 0],
            [3, 2, 0],
            [0, 2, 0]
        ],
        [[0, 1, 2, 3]]
    )
    const ordinary = importer.TraceStepTopology(bytes, { faceIds: [faceId] })
    assert.equal(ordinary.faces[0].wires[0].classification, undefined)
    const traced = importer.TraceStepTopology(bytes, { faceIds: [faceId], traceClassification: true })
    const classification = traced.faces[0].wires[0].classification
    assert.equal(classification.infiniteState, 1)
    assert.equal(classification.wireMidpoints.length, 1)
    assert.equal(classification.wireMidpoints[0].length, 4)
    assert.ok(classification.wireMidpoints[0].every((point) => point.state === 2 && point.point.length === 2))
})

test('reference topology diagnostics report transferred shells and actual free bounds before meshing', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    assert.equal(typeof importer.TraceStepTopology, 'function')
    const bytes = buildBoxFixture()
    const result = importer.TraceStepTopology(bytes, null)

    assert.equal(result.success, true)
    assert.equal(result.faceCount, 6)
    assert.equal(result.edgeCount, 12)
    assert.equal(result.shells.length, 1)
    assert.equal(result.shells[0].faceIds.length, 6)
    assert.ok(result.shells[0].faceIds.every((id) => id > 0))
    assert.equal(result.shells[0].closed, true)
    assert.deepEqual(result.shells[0].freeEdges, [])
})

test('reference topology diagnostics expose selected transferred face wires without meshing', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const bytes = buildBoxFixture()
    const result = importer.TraceStepTopology(bytes, { faceIds: [50] })

    assert.equal(result.faces.length, 1)
    assert.equal(result.faces[0].sourceId, 50)
    assert.equal(result.faces[0].wires.length, 1)
    assert.equal(result.faces[0].wires[0].isOuter, true)
    assert.equal(result.faces[0].wires[0].edges.length, 4)
    assert.deepEqual(
        [...result.faces[0].wires[0].topologyEdgeIds].sort((a, b) => a - b),
        result.faces[0].wires[0].edges.map((edge) => edge.sourceId).sort((a, b) => a - b)
    )
    for (const edge of result.faces[0].wires[0].edges) {
        assert.ok(edge.sourceId > 0)
        assert.equal(edge.vertices.length, 2)
        assert.equal(edge.vertexTolerances.length, 2)
        assert.ok(edge.vertexTolerances.every((tolerance) => tolerance >= 1e-7))
        assert.equal(edge.vertexSourceIds.length, 2)
        assert.ok(edge.vertexSourceIds.every((sourceId) => Number.isInteger(sourceId) && sourceId >= 0))
        assert.equal(edge.uvEndpoints.length, 2)
        assert.equal(geometryKind(edge.curveType), 'Line')
        assert.ok(edge.lastParameter > edge.firstParameter)
    }
})

test('reference topology diagnostics can independently disable STEP shape processing', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const bytes = buildBoxFixture()
    const result = importer.TraceStepTopology(bytes, { faceIds: [50], disableShapeProcessing: true })

    assert.equal(result.success, true)
    assert.equal(result.shapeProcessingDisabled, true)
    assert.equal(result.faceCount, 6)
    assert.equal(result.faces[0].wires[0].topologyEdgeIds.length, 4)
})

test('reference topology diagnostics override individual topology-repair parameters while retaining defaults', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const { bytes, faceId } = disjointPlanarRegions()
    const baseline = importer.TraceStepTopology(bytes, { faceIds: [faceId] })
    const unsplit = importer.TraceStepTopology(bytes, {
        faceIds: [faceId],
        shapeFixParameters: { 'FixShape.FixSplitFaceMode': 0 }
    })
    assert.equal(baseline.success, true)
    assert.equal(unsplit.success, true)
    assert.equal(baseline.faces.length, 2)
    assert.equal(unsplit.faces.length, 1)
    assert.equal(unsplit.faceCount, baseline.faceCount - 1)
    assert.equal(unsplit.shapeProcessingDisabled, false)
})

test('reference topology diagnostic overrides validate keys and finite scalar values', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const bytes = buildBoxFixture()
    for (const shapeFixParameters of [[], { 'FixShape.FixFaceMode': NaN }, { 'FixShape.FixFaceMode': {} }, { unrelated: '0' }]) {
        assert.equal(importer.TraceStepTopology(bytes, { shapeFixParameters }).success, false)
    }
    const result = importer.TraceStepTopology(bytes, { shapeFixParameters: { 'FixShape.FixFaceMode': '0' } })
    assert.equal(result.success, true)
    assert.equal(result.faceCount, 6)
})

test('reference wire-healing checkpoints are opt-in and preserve ordinary transfer', async () => {
    const logs = []
    const importer = await require(referenceModulePath)({ print: (line) => logs.push(line), printErr: () => {} })
    const bytes = buildBoxFixture()
    const traced = importer.TraceStepTopology(bytes, { traceHealing: true })
    assert.equal(traced.success, true)
    const records = logs.filter((line) => startsWithEvent(line, 'SHAPE_HEALING|')).map((line) => JSON.parse(line.split('|')[1]))
    assert.ok(records.some((record) => record.stage === 'before_self_intersection'))
    assert.ok(records.every((record) => record.edges.every((edge) => edge.vertices.length === 2)))
    logs.length = 0
    const ordinary = importer.TraceStepTopology(bytes, null)
    assert.deepEqual(ordinary, traced)
    assert.ok(logs.every((line) => !startsWithEvent(line, 'SHAPE_HEALING|')))
})

test('disabling reference shape processing exposes a source face before the normal healing split', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const { bytes, faceId } = disjointPlanarRegions()
    const transferred = importer.TraceStepTopology(bytes, { faceIds: [faceId], disableShapeProcessing: true })
    const healed = importer.TraceStepTopology(bytes, { faceIds: [faceId] })

    assert.equal(transferred.faces.length, 1)
    assert.equal(healed.faces.length, 2)
    assert.equal(transferred.faceCount + 1, healed.faceCount)
})

test('reference transfer diagnostics expose analytic circle and torus placement frames', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })

    for (const rotated of [false, true]) {
        const bytes = buildSplitMeridianTorusFixture({ rotated, scale: rotated ? 1.5 : 1 })
        const result = importer.TraceStepTopology(bytes, { faceIds: [12] })
        assert.equal(result.success, true)
        assert.equal(result.faces.length, 1)
        for (const face of result.faces) {
            assert.ok(['ToroidalSurface', 'RectangularTrimmedSurface'].includes(geometryKind(face.surfaceType)))
            assert.ok(face.torus.majorRadius > 0)
            assert.ok(face.torus.minorRadius > 0)
            assert.equal(face.surfaceLocation.length, 3)
            const circles = face.wires.flatMap((wire) => wire.edges).filter((edge) => geometryKind(edge.curveType) === 'Circle')
            assert.ok(circles.length > 0)
            for (const descriptor of [face.torus, face.localTorus, ...circles.flatMap((edge) => [edge.circle, edge.localCircle])]) {
                for (const key of ['origin', 'xAxis', 'yAxis', 'zAxis']) {
                    assert.equal(descriptor[key].length, 3)
                    assert.ok(descriptor[key].every(Number.isFinite))
                }
                for (const key of ['xAxis', 'yAxis', 'zAxis']) {
                    assert.ok(Math.abs(Math.hypot(...descriptor[key]) - 1) < 1e-14)
                }
            }
        }
    }
})
