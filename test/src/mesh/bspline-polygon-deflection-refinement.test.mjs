import { BsplineRefinementCandidates } from '../../../src/mesh/sampler/bspline/refinement/candidate-collection.mjs'
import { BsplinePrecontrol } from '../../../src/mesh/sampler/bspline/refinement/precontrol-and-scale.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


test('live reference containment rejects a point a single representable step outside a free edge', () => {
    assert.equal(
        ReplayLinks.classifyTriangleContainment([[0, 0], [1, 0], [0, 1]], [0, 1, 2], [0.5, 0.5 + Number.EPSILON], new Set()).contains,
        false
    )
})

test('reference Watson export preserves the inserted-first element order for control-point arithmetic', () => {
    const boundary = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1]
    ]
    const result = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(
        boundary,
        { positions: boundary, indices: [0, 1, 2, 0, 2, 3] },
        [[0.4, 0.3]],
        { constraintMode: 'replay', cleanupAtEnd: false, applyReplayFrontierAdjust: false }
    )

    // Triangle construction stores the new-node link first. Vertex lookup
    // retains that origin, including on triangles touching a constrained boundary.
    assert.deepEqual(result.indices, [4, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0])
})

test('reference containment rejects a point on the negative side of a free edge', () => {
    const positions = [
        [0.04987385259489033, 0.08266313301371751],
        [0.14227172687594844, 9.154852510323568e-15],
        [0.1847957485621175, 7.055208376118659e-15]
    ]
    const candidate = [0.0806731440219097, 0.05510875534248139]

    assert.deepEqual(
        BsplinePrecontrol.classifyPreControlTriangle(positions, [0, 1, 2], candidate, new Set(), undefined, {
            useStoredTriangleOrientation: true
        }),
        {
            contains: false,
            outcome: 'inserted'
        }
    )
})

test('reference control replay accepts free-edge hits independently of the candidate source', () => {
    const triangulation = {
        positions: [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1]
        ],
        indices: [0, 1, 2, 0, 2, 3]
    }
    const boundaryEdgeKeys = BsplineRefinementCandidates.buildBoundaryEdgeKeys(4)
    const candidate = [0.5, 0.5]

    assert.equal(
        BsplinePrecontrol.resolvePreControlReplayDecision(triangulation, candidate, boundaryEdgeKeys, undefined, {
            candidateSource: 'triangle_center',
            candidateUv: candidate,
            rejectFreeEdgeTouchCandidateUv: () => true
        }),
        'inserted'
    )
    assert.equal(
        BsplinePrecontrol.resolvePreControlReplayDecision(triangulation, candidate, boundaryEdgeKeys, undefined, {
            candidateSource: 'link_midpoint_deflection'
        }),
        'inserted'
    )
})

test('ordered control replay skips tolerant-only triangle-center free-edge touches', () => {
    const triangulation = {
        positions: [
            [0, 0],
            [1, 0],
            [0, 1]
        ],
        indices: [0, 1, 2]
    }
    const boundaryEdgeKeys = new Set()
    const candidate = [0.5, 0.5000000000001]

    assert.equal(
        BsplinePrecontrol.resolvePreControlReplayDecision(triangulation, candidate, boundaryEdgeKeys, undefined, {
            candidateSource: 'triangle_center',
            candidateUv: candidate
        }),
        'skipped_no_triangle'
    )
    assert.equal(
        BsplinePrecontrol.resolvePreControlReplayDecision(triangulation, [0.5, 0.5], boundaryEdgeKeys, undefined, {
            candidateSource: 'link_midpoint_deflection'
        }),
        'inserted'
    )
})
