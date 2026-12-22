import { ControlNodeInsertion } from '../../../src/mesh/sampler/bspline/refinement/control-node-insertion.mjs'
import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRegisteredReplayInsertionSession } from '../../../src/mesh/sampler/bspline/refinement/registered-replay-insertion-session.mjs'
import { allocateInteriorNodeIndices } from '../../../src/mesh/sampler/bspline/polygons/interior-node-allocation.mjs'

/** Registers a complete range batch, then materializes the ordinary first insertion branch. */
function preparedDomain(boundary, candidates, scale, options) {
    const base = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(boundary, [], scale, 'bowyer_watson', 'replay', options)
    const { positions } = allocateInteriorNodeIndices(base.positions, candidates, true)
    const appended = positions.slice(base.positions.length)
    const registered = {
        ...base,
        positions,
        nodeEvaluationUvs: [...(base.nodeEvaluationUvs ?? base.positions), ...appended.map((uv) => uv.slice())],
        scaledPositions: [...base.scaledPositions, ...appended.map((uv) => BsplineRangeScale.scaleUvToFaceBasis(uv, scale))],
        computedScaledPositions: [...base.computedScaledPositions, ...appended.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, scale))]
    }
    return ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(boundary, registered, [candidates[0]], scale, 'replay', options)
}

for (const boundary of [
    [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4]
    ],
    [
        [0, 0],
        [4, 0],
        [5, 2],
        [2, 5],
        [0, 4]
    ]
]) {
    for (const preserveReplayTriangleOrder of [false, true]) {
        test(`deferred registered replay session preserves every graph and UV field (${boundary.length} corners, stored order ${preserveReplayTriangleOrder})`, () => {
            const scale = {
                rangeU: [-0.3, 5.3],
                rangeV: [-0.7, 5.7],
                deltaU: 0.17,
                deltaV: 0.31,
                gridStepU: 0.17 / 25.4,
                gridStepV: 0.31 / 25.4,
                circleCellCounts: [3, 3]
            }
            const candidates = [
                [1.1, 1.3],
                [2.1, 1.7],
                [1.1, 1.3],
                [1.1 + 2e-13, 1.3],
                [2.2, 2.8],
                [8, 9],
                [0, 0]
            ]
            const options = {
                applyReplayFrontierAdjust: false,
                cleanupAtEnd: false,
                collectReplayOutcomes: true,
                preserveReplayTriangleOrder,
                deferExports: true
            }
            let copied = preparedDomain(boundary, candidates, scale, options)
            const owned = preparedDomain(boundary, candidates, scale, options)
            const session = createRegisteredReplayInsertionSession(boundary.length, owned, scale, options)
            assert.ok(session)
            for (const candidate of candidates.slice(1)) {
                copied = ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(boundary, copied, [candidate], scale, 'replay', options)
                const actual = session.insert(candidate)
                for (const key of [
                    'positions',
                    'nodeEvaluationUvs',
                    'scaledPositions',
                    'computedScaledPositions',

                    'insertedUvs',
                    'replayOutcomes'
                ])
                    assert.deepEqual(actual[key], copied[key], key)
                assert.deepEqual([...actual.replayState.links], [...copied.replayState.links])
                assert.deepEqual([...actual.replayState.triangles], [...copied.replayState.triangles])
                assert.deepEqual(actual.replayState.deletedLinkIds, copied.replayState.deletedLinkIds)
                assert.deepEqual(actual.replayState.computedCircleSelection.cells, copied.replayState.computedCircleSelection.cells)
            }
            const final = session.materialize()
            for (const key of ['indices', 'triangleOrders', 'preFrontierAdjustIndices']) assert.deepEqual(final[key], copied[key], key)
            const previousSize = owned.replayState.triangles.size
            assert.equal(session.insert([0.123, 0.456]), null, 'Unknown nodes must fall back to ordinary registration')
            assert.equal(owned.replayState.triangles.size, previousSize)
        })
    }
}
