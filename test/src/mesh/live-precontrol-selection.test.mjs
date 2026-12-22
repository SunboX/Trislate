import { BsplinePrecontrol } from '../../../src/mesh/sampler/bspline/refinement/precontrol-and-scale.mjs'
import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import { BsplineRefinementCandidates } from '../../../src/mesh/sampler/bspline/refinement/candidate-collection.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

for (const boundary of [
    [
        [-2, -1],
        [3, -1],
        [3, 4],
        [-2, 4]
    ],
    [
        [-2, -1],
        [3, -1],
        [4, 2],
        [1, 5],
        [-2, 4]
    ]
]) {
    test(`live circle lookup preserves full-scan decisions on ${boundary.length} corners and skips dead indexed triangles`, () => {
        const scale = {
            rangeU: [-3, 5],
            rangeV: [-2, 6],
            deltaU: 0.17,
            deltaV: 0.31,
            gridStepU: 0.17,
            gridStepV: 0.31,
            circleCellCounts: [3, 4]
        }
        const triangulation = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(boundary, [], scale, 'bowyer_watson', 'replay', {
            applyReplayFrontierAdjust: false
        })
        const edges = BsplineRefinementCandidates.buildBoundaryEdgeKeys(boundary.length)
        const state = triangulation.replayState
        assert.ok(state.computedCircleSelection)
        const select = state.computedCircleSelection.selectTriangleIds.bind(state.computedCircleSelection)
        let calls = 0
        state.computedCircleSelection.selectTriangleIds = (point) => {
            calls++
            return select(point)
        }
        const queries = Array.from({ length: 31 }, (_, i) => [((i % 6) - 2) * 0.71, (Math.floor(i / 6) - 1) * 0.83]).concat(boundary)
        for (const point of queries) {
            const expected = BsplinePrecontrol.resolvePreControlReplayDecision(triangulation, point, edges)
            assert.equal(
                BsplinePrecontrol.resolvePreControlReplayDecision(triangulation, point, edges, undefined, { useLiveReplayState: true }),
                expected
            )
        }
        assert.equal(calls, queries.length)
        state.triangles.clear()
        state.triangles.values = () => {
            throw new Error('an indexed query must not enumerate the domain')
        }
        assert.equal(
            BsplinePrecontrol.resolvePreControlReplayDecision(triangulation, [0, 0], edges, undefined, { useLiveReplayState: true }),
            'skipped_no_triangle'
        )
    })
}
