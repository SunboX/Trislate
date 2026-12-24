import { buildCircleSelector } from '../helpers/circle-selector.mjs'
import { countReads } from '../helpers/counted-reads.mjs'
import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { CircleCellMap } from '../../../src/mesh/sampler/bspline/polygons/circle-cells.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { BsplineRefinementCandidates } from '../../../src/mesh/sampler/bspline/refinement/candidate-collection.mjs'
import { ReplayTriangles } from '../../../src/mesh/sampler/bspline/polygons/cavity-state.mjs'
import { ReplayCavity } from '../../../src/mesh/sampler/bspline/polygons/cavity-replay.mjs'
import { DelaunayTriangles } from '../../../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


test('explicit constraint storage directions keep the material-side boundary traversal', () => {
    const storedEdges = [
        [0, 1],
        [2, 1],
        [3, 2],
        [3, 0]
    ]
    const order = BoundaryConstraintEdges.buildEdgeOrder(4, storedEdges, 'boundary')
    const storedOrder = BoundaryConstraintEdges.buildEdgeOrder(4, storedEdges)

    assert.deepEqual(order.get('0,1'), [0, 1])
    assert.deepEqual(order.get('1,2'), [1, 2])
    assert.deepEqual(order.get('2,3'), [2, 3])
    assert.deepEqual(order.get('0,3'), [3, 0])
    assert.deepEqual(storedOrder.get('1,2'), [2, 1])
})

test('describeTriangleCircumcircle2D keeps the farthest vertex distance in the returned radius', () => {
    const first = [20740112.5976586, 0.000002904640779227408]
    const second = [29123609.931005068, 0.00005704290717374252]
    const third = [20739959.812203024, 0.00008782703018687344]

    const circumcircle = DelaunayTriangles.describeCircumcircle2D(first, second, third)

    assert.ok(circumcircle, 'Expected a finite circumcircle for the asymmetric stress triangle')

    const radiusCandidates = [first, second, third].map(
        (point) => (circumcircle.center[0] - point[0]) ** 2 + (circumcircle.center[1] - point[1]) ** 2
    )
    const maxRadiusSquared = Math.max(...radiusCandidates)

    const relativeError = Math.abs(circumcircle.radiusSquared - maxRadiusSquared) / maxRadiusSquared
    assert.ok(relativeError <= 1e-15, 'The circumcircle radius should retain the farthest triangle vertex instead of only the first one')
})

test('reference circumcircle rejects a subnormal determinant before reciprocal overflow', () => {
    assert.equal(DelaunayTriangles.describeCircumcircle2D([0, 0], [1, 0], [2, 1e-310]), null)
})

test('describeSelectionCircle2D adds reference epsilon after taking the square root', () => {
    const first = [2.623527951756157, 27.272342540991517]
    const second = [2.623527951756157, 24.063831663187983]
    const third = [3.935291927634235, 24.063831663187983]

    const circumcircle = DelaunayTriangles.describeSelectionCircle2D(first, second, third)

    assert.ok(circumcircle, 'Expected a finite circumcircle for the right-triangle stress case')

    const maxRadiusSquared = Math.max(
        ...[first, second, third].map((point) => (circumcircle.center[0] - point[0]) ** 2 + (circumcircle.center[1] - point[1]) ** 2)
    )

    const referenceStoredRadius = Math.sqrt(maxRadiusSquared) + 2 * Number.EPSILON

    assert.equal(circumcircle.radius, referenceStoredRadius)
    assert.equal(circumcircle.radiusSquared, referenceStoredRadius * referenceStoredRadius)
})

test('reference stored radius preserves the compiled near-cocircular rejection', () => {
    const first = [1.1475380446783245, 3.644926305665373]
    const second = [1.1475380446783245, 3.5751172673406595]
    const third = [1.2150402826005788, 3.5402127481783032]
    const candidate = [1.2150402826005788, 3.679830824827729]

    const circumcircle = DelaunayTriangles.describeSelectionCircle2D(first, second, third)

    assert.ok(circumcircle, 'Expected a finite control-mesh circumcircle')
    // The diagnostic computes the circumcircle directly from the three vertices.
    // The rounded input corner is outside its stored circle; increasing epsilon to include it
    // would disagree with the reference arithmetic and change unrelated Delaunay cavity decisions.
    assert.deepEqual(circumcircle, {
        center: [1.2083621651158976, 3.6100217865030158],
        radius: 0.07012773406406662,
        radiusSquared: 0.00491789908496045
    })
    const delta =
        (candidate[0] - circumcircle.center[0]) ** 2 +
        (candidate[1] - circumcircle.center[1]) ** 2 -
        circumcircle.radiusSquared
    assert.equal(delta, 6.245004513516506e-17)
})

test('squareDeflectionOfSegment measures distance to the supporting line', () => {
    assert.equal(BsplineRefinementCandidates.squareDeflectionOfSegment([2, 3, 0], [0, 0, 0], [1, 0, 0]), 9)
    assert.equal(BsplineRefinementCandidates.squareDeflectionOfSegment([2, 3, 0], [0, 0, 0], [1e-8, 0, 0]), 13)
})

test('reference circle selector lazily purges deleted circles from inspected cells', () => {
    const positions = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1]
    ]
    const selector = buildCircleSelector(
        positions,
        [
            { id: 1, nodes: [0, 1, 2] },
            { id: 2, nodes: [1, 3, 2] }
        ],
        [1, 1]
    )

    assert.ok(selector, 'Expected a circle selector for the two-triangle mesh')
    assert.ok(selector.cells.get('0,0')?.includes(1), 'The first triangle circle should initially be linked in the inspected cell')

    selector.deleteTriangle(1)

    assert.ok(selector.circles.get(1)?.radius < 0, 'Reference marks deleted circles instead of removing the stored circle immediately')
    assert.ok(selector.cells.get('0,0')?.includes(1), 'Reference leaves deleted circle ids in cell lists until that cell is inspected')

    selector.selectTriangleIds([0.25, 0.25])

    assert.equal(selector.cells.get('0,0')?.includes(1), false, 'Inspecting the cell should purge deleted circle ids from that cell')
})

test('reference circle selector clones isolate later cell and circle mutations', () => {
    const positions = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1]
    ]
    const selector = buildCircleSelector(
        positions,
        [
            { id: 1, nodes: [0, 1, 2] },
            { id: 2, nodes: [1, 3, 2] }
        ],
        [1, 1]
    )
    const cloned = selector.clone()
    const originalCell = selector.cells.get('0,0').slice()
    const originalFirstRadius = selector.circles.get(1).radius
    const clonedSecondRadius = cloned.circles.get(2).radius

    cloned.deleteTriangle(1)
    cloned.bindTriangleNodes(3, [0, 3, 2])
    selector.deleteTriangle(2)

    assert.equal(selector.circles.get(1).radius, originalFirstRadius)
    assert.ok(cloned.circles.get(1).radius < 0)
    assert.deepEqual(selector.cells.get('0,0'), originalCell)
    assert.equal(cloned.cells.get('0,0').at(-1), 3)
    assert.equal(cloned.circles.get(2).radius, clonedSecondRadius)
    assert.ok(selector.circles.get(2).radius < 0)
})

test('reference circle selector retains newest-first selection without quadratic cell insertion', (t) => {
    const positions = [
        [0, 0],
        [1, 0],
        [0, 1]
    ]
    const triangleCount = 2000
    const triangles = Array.from({ length: triangleCount }, (_, index) => ({
        id: index + 1,
        nodes: [0, 1, 2]
    }))

    const counter = { reads: 0 }
    const { setAt } = CircleCellMap.prototype
    t.mock.method(CircleCellMap.prototype, 'setAt', function (u, v, list) {
        return setAt.call(this, u, v, countReads(list, counter))
    })

    const selector = buildCircleSelector(positions, triangles, [1, 1])
    const { reads } = counter
    const selectedTriangleIds = selector.selectTriangleIds([0.25, 0.25])

    assert.equal(selectedTriangleIds[0], triangleCount)
    assert.equal(selectedTriangleIds.at(-1), 1)
    assert.ok(reads < 20 * triangleCount, `Expected a few reads of the cells for each circle, received ${reads / triangleCount}`)
})

test('reference replay triangle circles use addTriangle creation node order', () => {
    const positions = [
        [0, 0],
        [1, 0],
        [0.5, 0.5]
    ]
    const replayState = {
        links: new Map(),
        linkIdsByKey: new Map(),
        nodeLinks: new Map(),
        triangles: new Map(),
        deletedLinkIds: [],
        nextLinkId: 1,
        nextTriangleId: 1,
        computedCircleSelection: buildCircleSelector(positions, [], [1, 1])
    }
    const boundaryInfo = ReplayTriangles.ensureLink(replayState, 0, 1, false)

    const decision = ReplayLinks.createTriangleDecision(replayState, positions, boundaryInfo, 2)

    assert.equal(decision?.outcome, 'direct')
    assert.deepEqual(
        replayState.computedCircleSelection.circles.get(decision.triangleId)?.nodes,
        [0, 2, 1],
        'The circumcircle must retain the vertex order used to construct the triangle'
    )
})

test('reference replay containment requires the positive vertex winding for a free-edge midpoint', () => {
    const positions = [
        [23.817402584396877, 60.68798573319245],
        [47.634805168795076, 91.03197859971898],
        [35.72610387659374, 60.68798573319245]
    ]
    const point = [35.72610387659597, 75.85998216645571]
    const constrainedEdges = new Set()

    assert.deepEqual(ReplayLinks.classifyTriangleContainment(positions, [0, 1, 2], point, constrainedEdges), {
        contains: false,
        outcome: 'inserted',
        edge: null
    })
    assert.deepEqual(ReplayLinks.classifyTriangleContainment(positions, [0, 2, 1], point, constrainedEdges), {
        contains: true,
        strictContains: true,
        outcome: 'touches_free_edge',
        edge: [1, 0]
    })
})

test('reference left-polygon cleanup removes existing triangles before remeshing', () => {
    const replayState = ReplayTriangles.createState(
        [
            [0, 1, 2],
            [0, 2, 3]
        ],
        new Set()
    )

    const polygonEdges = ['0,1', '1,2', '2,3', '0,3'].map((key) => replayState.linkIdsByKey.get(key))
    const deletedTriangleCount = ReplayLinks.cleanupPolygonLeftTriangles(replayState, [0, 1, 2, 3])

    assert.equal(deletedTriangleCount, 2)
    assert.equal(replayState.triangles.size, 0)
    assert.ok(polygonEdges.every((edgeId) => replayState.links.has(edgeId)), 'Polygon links must remain available for retriangulation')
})

test('reference replay cavity expansion trusts the preselected shot-circle list', () => {
    const positions = [
        [2.1600716135121489, 6.5414653308849404],
        [0, 6.8430806272269393],
        [0, 6.5414653308849404],
        [1, 7],
        [2.1600716135121489, 6.8430806272269393]
    ]
    const replayState = {
        links: new Map(),
        linkIdsByKey: new Map(),
        nodeLinks: new Map(),
        triangles: new Map(),
        deletedLinkIds: [],
        nextLinkId: 1,
        nextTriangleId: 1,
        computedCircleSelection: null
    }
    const seedTriangleId = ReplayTriangles.addTriangleFromNodes(replayState, [0, 1, 3], new Set())
    const selectedNeighborId = ReplayTriangles.addTriangleFromNodes(replayState, [0, 1, 2], new Set())

    const cavity = ReplayCavity.collectCavityLoopEdges(positions, replayState, positions[4], seedTriangleId, [selectedNeighborId])

    assert.deepEqual(
        [...cavity.deletedTriangles].sort((left, right) => left - right),
        [seedTriangleId, selectedNeighborId],
        'Reference deletes connected triangles from the selected shot-circle list without recomputing their circles'
    )
})

test('insertInteriorPointsIntoConstrainedTriangulation does not require DEBUG_REPLAY_POINT to be set', () => {
    const previousDebugReplayPoint = process.env.DEBUG_REPLAY_POINT
    delete process.env.DEBUG_REPLAY_POINT

    try {
        const triangulation = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(
            [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 1]
            ],
            {
                positions: [
                    [0, 0],
                    [1, 0],
                    [1, 1],
                    [0, 1]
                ],
                indices: [0, 1, 2, 0, 2, 3]
            },
            [[0.5, 0.5]],
            {
                constraintMode: 'replay',
                interiorInsertionOrder: 'source',
                collectReplayOutcomes: true
            }
        )

        assert.equal(triangulation.positions.length, 5)
        assert.equal(triangulation.indices.length / 3, 4)
        assert.deepEqual(triangulation.replayOutcomes, [
            {
                pointIndex: 4,
                uv: [0.5, 0.5],
                outcome: 'inserted'
            }
        ])
    } finally {
        if (previousDebugReplayPoint === undefined) {
            delete process.env.DEBUG_REPLAY_POINT
        } else {
            process.env.DEBUG_REPLAY_POINT = previousDebugReplayPoint
        }
    }
})

test('control replay can reject a generated node that only touches a free triangle edge', () => {
    const boundaryUvs = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1]
    ]
    const triangulation = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(
        boundaryUvs,
        {
            positions: boundaryUvs,
            indices: [0, 1, 2]
        },
        [[0.5, 0.5000000000000001]],
        {
            constraintMode: 'replay',
            interiorInsertionOrder: 'source',
            collectReplayOutcomes: true,
            rejectFreeEdgeTouchCandidateUv: () => true
        }
    )

    assert.equal(triangulation.positions.length, 4)
    assert.equal(triangulation.indices.length / 3, 2)
    assert.deepEqual(triangulation.replayOutcomes, [
        {
            pointIndex: 4,
            uv: [0.5, 0.5000000000000001],
            outcome: 'skipped_no_triangle'
        }
    ])
})

test('insertInteriorPointsIntoConstrainedTriangulation honors the optional replay geometry scale', () => {
    const boundaryUvs = [
        [0, 0],
        [1.1214796021673221, 2.1756478969834774],
        [1.2610702884093299, 2.3794964901240854],
        [0, 3]
    ]
    const triangulation = {
        positions: [...boundaryUvs, [1.1214796021673221, 2.309371977217415]],
        indices: [4, 1, 2]
    }
    const interiorUvs = [[1.1814552308985713, 2.309371977217415]]

    const rawReplay = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundaryUvs, triangulation, interiorUvs, {
        constraintMode: 'replay',
        interiorInsertionOrder: 'source',
        collectReplayOutcomes: true,
        cleanupAtEnd: false
    })
    const scaledReplay = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundaryUvs, triangulation, interiorUvs, {
        constraintMode: 'replay',
        interiorInsertionOrder: 'source',
        collectReplayOutcomes: true,
        cleanupAtEnd: false,
        geometryScale: {
            rangeU: [0, 2],
            rangeV: [0, 3],
            deltaU: 0.5,
            deltaV: 1
        }
    })

    assert.equal(rawReplay.replayOutcomes?.[0]?.outcome, 'skipped_frontier')
    assert.equal(scaledReplay.replayOutcomes?.[0]?.outcome, 'inserted')
})
