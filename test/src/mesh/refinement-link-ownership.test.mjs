import assert from 'node:assert/strict'
import test from 'node:test'
import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { ReplayLinkIndex } from '../../../src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs'
import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from '../../../src/mesh/sampler/bspline/refinement/refinement-control-loop.mjs'
import { createUvNodeRegistry } from '../../../src/mesh/sampler/triangulation/uv-node-registry.mjs'

const boundary = [[0, 0], [1, 0], [1, 1], [0, 1]]
const range = { rangeU: [0, 1], rangeV: [0, 1], deltaU: 1, deltaV: 1 }

test('private scaled control meshes publish the same endpoint index after reference link insertion', () => {
    for (const scale of [null, range]) {
        const args = [boundary, [[0.65, 0.4], [0.3, 0.2]], scale, 'bowyer_watson', 'replay']
        const published = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(...args)
        const owned = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(...args, { retainReplayState: 'private' })
        assert.deepEqual(owned.indices, published.indices)
        assert.deepEqual(owned.triangleOrders, published.triangleOrders)
        assert.equal(owned.replayState.linkIdsByKey.size, 0)
        assert.ok(published.replayState.linkIdsByKey.size > 0)
        for (const link of published.replayState.links.values()) {
            assert.equal(ReplayLinkIndex.resolveId(owned.replayState, link.lastNode, link.firstNode), link.id)
        }
        ReplayLinkIndex.release(owned.replayState)
        assert.deepEqual([...owned.replayState.linkIdsByKey], [...published.replayState.linkIdsByKey])
    }
})

test('forking a privately owned control graph publishes the new branch and leaves its source independent', () => {
    const options = { retainReplayState: 'private' }
    const initial = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(boundary, [], null, 'bowyer_watson', 'replay', options)
    const inserted = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, initial, [[0.45, 0.6]], {
        constraintMode: 'replay',
        cleanupAtEnd: false
    })
    assert.notEqual(inserted.replayState, initial.replayState)
    assert.equal(initial.replayState.linkIdsByKey.size, 0)
    assert.ok(inserted.replayState.links.size > 0)
    for (const link of inserted.replayState.links.values()) {
        assert.equal(inserted.replayState.linkIdsByKey.get(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode)), link.id)
    }
})

test('deflection rejection hooks receive a live, writable endpoint map', () => {
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 1]]]
    }
    const registry = createUvNodeRegistry(2e-8, 2e-8)
    for (const uv of boundary) {
        registry.register(uv)
    }
    let observed = 0
    const result = refineConstrainedBsplinePolygonInteriorUvsByDeflection(surface, boundary, [], {
        linearDeflection: 0.01,
        minimumCurveLength: 0.001,
        angularDeflection: 0.5
    }, {
        targetInteriorCount: Infinity,
        maxIterations: 2,
        allowPartial: true,
        triangulationMode: 'bowyer_watson',
        constraintMode: 'replay',
        rangeScale: range,
        registerNodeIndex: (uv) => registry.register(uv),
        /**
         * Checks the public graph passed as part of the candidate options.
         * @returns {boolean} Keep evaluating the candidate.
         */
        rejectAngularLinkCandidateUv() {
            const state = this.controlCircleState
            for (const link of state.links.values()) {
                assert.equal(state.linkIdsByKey.get(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode)), link.id)
            }
            state.linkIdsByKey.set('observation', ++observed)
            return false
        }
    })
    assert.ok(observed > 0)
    assert.ok(result.indices.length > 0)
})
