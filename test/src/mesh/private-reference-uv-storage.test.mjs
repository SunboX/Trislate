import assert from 'node:assert/strict'
import test from 'node:test'
import { ControlNodeInsertion } from '../../../src/mesh/sampler/bspline/refinement/control-node-insertion.mjs'
import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'

// Different U and V scales make accidental use of the document-space metric visible.
const range = {
    rangeU: [-2, 5],
    rangeV: [-3, 5],
    deltaU: 1.75,
    deltaV: 2.41,
    gridStepU: 0.31,
    gridStepV: 0.203,
    circleCellCounts: [3, 4]
}
const boundary = [[-1, -2], [4, -1], [3, 4], [0, 3]]

test('private Watson insertion keeps evaluation UVs and the reference metric through successive batches', (t) => {
    const scale = t.mock.method(BsplineRangeScale, 'scaleUvToFaceBasis')
    const options = { preserveReplayTriangleOrder: true, boundaryBaseUvs: boundary }
    const seeds = [[1.1, 0.6]]
    let published = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(
        boundary, seeds, range, 'bowyer_watson', 'replay', options
    )
    assert.equal(scale.mock.callCount(), published.positions.length)
    scale.mock.resetCalls()
    let owned = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(
        boundary, seeds, range, 'bowyer_watson', 'replay', { ...options, retainReplayState: 'private' }
    )
    for (const batch of [[], [[2.3, 0.6]], [[1, 1.9], [0.2, 0.8]]]) {
        if (batch.length > 0) {
            published = ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(
                boundary, published, batch, range, 'replay', options
            )
            scale.mock.resetCalls()
            owned = ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(
                boundary, owned, batch, range, 'replay', options
            )
        }
        assert.equal(scale.mock.callCount(), 0)
        assert.equal(owned.scaledPositions, undefined)
        assert.notDeepEqual(published.scaledPositions, published.computedScaledPositions)
        for (const field of ['nodeEvaluationUvs', 'positions', 'computedScaledPositions', 'indices', 'triangleOrders']) {
            assert.deepEqual(owned[field], published[field], field)
        }
    }
})

test('triangulators without a reference range retain independently writable position arrays', () => {
    for (const mode of ['incremental', 'delaunay', 'bowyer_watson']) {
        const mesh = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(
            boundary, [], null, mode, 'replay', { retainReplayState: 'private' }
        )
        assert.ok(mesh.indices.length > 0)
        assert.deepEqual(mesh.nodeEvaluationUvs, mesh.positions)
        assert.deepEqual(mesh.scaledPositions, mesh.positions)
        mesh.scaledPositions[0][0] += 1
        assert.deepEqual(mesh.positions, mesh.nodeEvaluationUvs)
        assert.notEqual(mesh.scaledPositions[0][0], mesh.positions[0][0])
    }
})
