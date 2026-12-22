import assert from 'node:assert/strict'
import { buildBoxFixture } from '../../helpers/box.mjs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

/**
 * Renumbers a repository-owned box so STEP identifiers cannot be confused with model indices.
 *
 * @returns {{bytes: Uint8Array, faceIds: number[], edgeIds: number[]}} Sparse STEP payload and entity identities.
 */
function buildSparseBox() {
    const original = new TextDecoder().decode(buildBoxFixture())
    const source = original.replace(/#(\d+)/g, (_, value) => `#${10000 + Number(value) * 7}`)
    const faceIds = [...source.matchAll(/#(\d+)\s*=\s*ADVANCED_FACE\s*\(/g)].map((match) => Number(match[1]))
    const edgeIds = [...source.matchAll(/#(\d+)\s*=\s*EDGE_CURVE\s*\(/g)].map((match) => Number(match[1]))
    return { bytes: new TextEncoder().encode(source), faceIds, edgeIds }
}

/**
 * Loads the local diagnostic module with its verbose trace stream suppressed in test output.
 *
 * @returns {Promise<object>} Initialized reference bridge.
 */
async function loadReferenceImporter() {
    return require(referenceModulePath)({ print: () => {}, printErr: () => {} })
}

test('reference trace resolves sparse STEP face identifiers through transfer subshape binders', async () => {
    const { bytes, faceIds } = buildSparseBox()
    const importer = await loadReferenceImporter()
    const result = importer.ReadStepFileWithTrace(bytes, null, { faceIds: [faceIds[0]], traceOnly: true })

    assert.equal(result.success, true)
    assert.deepEqual(result.trace.faces.map((face) => face.faceId), [faceIds[0]])
    assert.ok(result.trace.faces[0].points.length >= 3)
    assert.ok(result.trace.faces[0].triangles.length >= 3)
})

test('reference trace resolves sparse STEP edge identifiers and their owning source faces', async () => {
    const { bytes, faceIds, edgeIds } = buildSparseBox()
    const importer = await loadReferenceImporter()
    const result = importer.ReadStepFileWithTrace(bytes, null, { edgeIds: [edgeIds[0]], traceOnly: true })

    assert.equal(result.success, true)
    assert.deepEqual(result.trace.edges.map((edge) => edge.edgeId), [edgeIds[0]])
    assert.equal(result.trace.edges[0].faceIds.length, 2)
    assert.ok(result.trace.edges[0].faceIds.every((id) => faceIds.includes(id)))
    assert.ok(result.trace.edges[0].finalPoints.length >= 2)
})

test('reference output face traces retain source identifiers without changing serialized geometry', async () => {
    const { bytes, faceIds } = buildSparseBox()
    const importer = await loadReferenceImporter()
    const ordinary = importer.ReadStepFile(bytes, null)
    const traced = importer.ReadStepFileWithTrace(bytes, null, { recordOutputFaces: true, traceFullShape: true })

    assert.equal(traced.success, true)
    assert.deepEqual(traced.trace.outputFaces.map((face) => face.sourceFaceId).sort((a, b) => a - b), faceIds)
    assert.deepEqual(traced.meshes, ordinary.meshes)
})

test('reference output faces retain their shared source identity when healing splits a STEP face', async () => {
    const { bytes, faceId } = createPlanarWireFixture(
        [[0, 0, 0], [3, 0, 0], [1, 2, 0], [6, 2, 0], [8, 2, 0], [8, 4, 0]],
        [[0, 1, 2], [3, 4, 5]]
    )
    const importer = await loadReferenceImporter()
    const result = importer.ReadStepFileWithTrace(bytes, null, {
        recordOutputFaces: true,
        outputFaceIds: [1, 2],
        traceOnly: true,
        recordControlIterationTriangulations: false
    })

    assert.equal(result.success, true)
    assert.deepEqual(result.trace.outputFaces.map((face) => face.sourceFaceId), [faceId, faceId])
})

test('reference output-face edge records retain pcurve metadata and final UV samples', async () => {
    const { bytes } = buildSparseBox()
    const importer = await loadReferenceImporter()
    const result = importer.ReadStepFileWithTrace(bytes, null, {
        recordOutputFaces: true,
        outputFaceIds: [1],
        traceOnly: true,
        traceFullShape: true,
        recordControlIterationTriangulations: false
    })
    assert.equal(result.success, true)
    const selectedEdges = result.trace.edges.filter((edge) => edge.faceId === 1 && edge.finalParameters.length > 0)
    assert.equal(selectedEdges.length, 4)
    for (const edge of selectedEdges) {
        assert.notEqual(edge.pcurveType, '', `Output edge ${edge.edgeId} pcurve type`)
        assert.equal(edge.finalUvs.length, edge.finalParameters.length, `Output edge ${edge.edgeId} UV samples`)
    }
})
