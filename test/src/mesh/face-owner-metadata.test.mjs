import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { captureMeshRepairSnapshot } from '../helpers/mesh-repair-snapshot.mjs'

/** Creates a face with multiple ordinary wires and an independent singular vertex. */
function createFace(id, firstEdgeId) {
    const first = { id: firstEdgeId, start: [0, 0, 0], end: [1, 0, 0] }
    const second = { id: firstEdgeId + 1, start: [1, 0, 0], end: [0, 0, 0] }
    const third = { id: firstEdgeId + 2, start: [2, 0, 0], end: [3, 0, 0] }
    return {
        id,
        sameSense: false,
        surface: { entity: { name: 'PLANE', linkedArgs: ['', null] } },
        bounds: [
            { edges: [first, second], sameSense: true },
            { edges: [third], sameSense: false },
            { edges: [], loopType: 'vertex', vertex: [-0, 2, 3] }
        ]
    }
}

test('incident edges retain one face metadata view and their own bound and edge occurrences', () => {
    const face = createFace(1, 10)
    const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs([face])
    const first = owners.get(10)[0]
    const second = owners.get(11)[0]
    const third = owners.get(12)[0]
    assert.deepEqual(first.faceBoundEdgeCounts, [2, 1, 0])
    assert.deepEqual(first.faceBoundSameSenses, [true, false, true])
    assert.deepEqual(first.faceBoundVertices, [null, null, [-0, 2, 3]])
    for (const key of [
        'faceBoundEdges',
        'faceBoundEdgeCounts',
        'faceBoundSameSenses',
        'faceBoundVertices',
        'faceBoundLackingTolerances',
        'faceBoundPeriodicConicalApices',
        'facePcurveTransferBoundEdges'
    ]) {
        assert.strictEqual(first[key], second[key])
        assert.strictEqual(first[key], third[key])
    }
    assert.strictEqual(first.edge, face.bounds[0].edges[0])
    assert.strictEqual(second.edge, face.bounds[0].edges[1])
    assert.strictEqual(third.boundEdges, face.bounds[1].edges)
    assert.equal(third.boundEdgeCount, 1)
    face.bounds[2].vertex[1] = 99
    assert.deepEqual(first.faceBoundVertices[2], [-0, 2, 3])
})

test('distinct faces retain independent metadata while shared edges keep stable owner order', () => {
    const firstFace = createFace(1, 10)
    const secondFace = createFace(2, 10)
    const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs([firstFace, secondFace])
    const [first, second] = owners.get(10)
    assert.deepEqual(
        owners.get(10).map((owner) => owner.faceId),
        [1, 2]
    )
    assert.notStrictEqual(first.faceBoundEdges, second.faceBoundEdges)
    assert.notStrictEqual(first.faceBoundVertices[2], second.faceBoundVertices[2])
    second.faceBoundVertices[2][1] = 17
    assert.deepEqual(first.faceBoundVertices[2], [-0, 2, 3])
})

test('the owner index records one occurrence per face and copies only explicitly assigned transfer precision', () => {
    const firstFace = createFace(1, 10)
    const secondFace = createFace(2, 10)
    Object.setPrototypeOf(firstFace, { representationPrecision: 0.1 })
    secondFace.representationPrecision = undefined
    secondFace.surface.entity.id = 18
    secondFace.bounds[1].edges.push(secondFace.bounds[0].edges[0])

    const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs([firstFace, secondFace])
    const edgeOwners = structuredClone(owners).get(10)
    assert.equal(edgeOwners.length, 2)
    assert.equal(Object.hasOwn(edgeOwners[0], 'representationPrecision'), false)
    assert.equal(Object.hasOwn(edgeOwners[1], 'representationPrecision'), true)
    assert.equal(edgeOwners[1].representationPrecision, undefined)
    assert.equal(edgeOwners[1].surfaceEntityKey, 'entity:18')
    assert.deepEqual(edgeOwners[1].boundEdges.map((edge) => edge.id), [10, 11])
})

test('checker snapshots preserve face metadata sharing inside an independent mutable topology graph', () => {
    const face = createFace(1, 10)
    const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs([face])
    const original = owners.get(10)[0]
    const component = new Map([[original.boundEdges, original]])
    const snapshot = captureMeshRepairSnapshot(component, owners, {})
    const copied = snapshot.owners.get(10)[0]
    assert.strictEqual(copied.faceBoundEdges, snapshot.owners.get(11)[0].faceBoundEdges)
    assert.notStrictEqual(copied.faceBoundEdges, original.faceBoundEdges)
    assert.notStrictEqual(copied.faceBoundVertices[2], original.faceBoundVertices[2])
    copied.faceBoundVertices[2][1] = 23
    copied.boundEdges[0].start[0] = 19
    assert.deepEqual(original.faceBoundVertices[2], [-0, 2, 3])
    assert.deepEqual(original.boundEdges[0].start, [0, 0, 0])
})
