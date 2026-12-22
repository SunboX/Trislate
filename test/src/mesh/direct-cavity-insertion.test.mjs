import assert from 'node:assert/strict'
import test from 'node:test'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { ReplayBoundaryTriangles } from '../../../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { DirectInsertion } from '../../../src/mesh/sampler/bspline/polygons/direct-insertion.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { LiveReplayCleanup } from '../../../src/mesh/sampler/bspline/polygons/live-replay-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import { MeshingFailure } from '../../../src/mesh/sampler/triangulation/mesh-failure.mjs'

/** @typedef {{inserted: number, deferred: number, largestCavity: number}} InsertionCounts */

/**
 * Produces a repeatable pseudo-random sequence.
 * @param {number} seed Initial state.
 * @returns {() => number} Generator of values in [0, 1).
 */
function randomSource(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 2 ** 32
    }
}

/**
 * Builds a star-shaped loop.
 * @param {number} count Number of loop nodes.
 * @param {(index: number) => number} radius Radius of each node.
 * @returns {number[][]} Counter-clockwise loop around the origin.
 */
function loop(count, radius) {
    return Array.from({ length: count }, (unused, index) => {
        const angle = (2 * Math.PI * index) / count
        return [radius(index) * Math.cos(angle), radius(index) * Math.sin(angle)]
    })
}

/**
 * Runs an operation with direct insertion counted or disabled.
 * @template T
 * @param {boolean} direct Whether private graphs may use direct insertion.
 * @param {() => T} run Operation.
 * @returns {{result: T, counts: InsertionCounts}} Result and the direct insertions it performed.
 */
function withDirectInsertion(direct, run) {
    const { accepts, insert } = DirectInsertion
    const counts = { inserted: 0, deferred: 0, largestCavity: 0 }
    if (!direct) {
        DirectInsertion.accepts = () => false
    }
    DirectInsertion.insert = (state, ...rest) => {
        const before = state.nextTriangleId
        const deferred = insert.call(DirectInsertion, state, ...rest)
        counts.inserted += 1
        counts.deferred += deferred ? 1 : 0
        counts.largestCavity = Math.max(counts.largestCavity, state.nextTriangleId - before)
        return deferred
    }
    try {
        return { result: StepMeshingScope.withPrivateStepMeshingInputs(run), counts }
    } finally {
        DirectInsertion.accepts = accepts
        DirectInsertion.insert = insert
    }
}

/**
 * Reads everything later insertions can observe in a private graph.
 * @param {import('../../../src/mesh/sampler/bspline/polygons/types.mjs').ReplayMesh} state Graph.
 * @returns {object} Independent snapshot.
 */
function snapshot(state) {
    const referenceElements = []
    state.triangles.forEachInBucketOrder((triangle, id) => referenceElements.push(id))
    const computedLinks = []
    state.links.forEachInBucketOrder((link, id) => computedLinks.push(id))
    return {
        links: [...state.links].map(([id, link]) => [id, { ...link, triangleIds: [...link.triangleIds] }]),
        computedLinks,
        queue: [...state.deletedLinkIds],
        retained: state.deletedLinkIds.map((id) => ({ ...state.links.get(id) })),
        nextLinkId: state.nextLinkId,
        nextTriangleId: state.nextTriangleId,
        triangles: [...state.triangles].map(([id, triangle]) => [id, [...triangle.edgeIds], [...triangle.edgeOrientations]]),
        referenceElements,
        nodeLinks: [...state.nodeLinks].map(([node, ids]) => [node, [...ids]]),
        cells: [...(state.computedCircleSelection?.cells ?? [])].map(([key, ids]) => [key, [...ids]])
    }
}

/**
 * Triangulates a face with direct and with general insertion and compares the complete graphs.
 * @param {number[][]} boundary Boundary nodes.
 * @param {number[][]} interior Interior nodes.
 * @param {object} [options={}] Further triangulation options.
 * @returns {InsertionCounts} Direct insertions performed.
 */
function assertSameTriangulation(boundary, interior, options = {}) {
    /**
     * Triangulates the face.
     * @returns {object} Triangulation, or the reference failure that ends it.
     */
    const run = () => {
        try {
            return StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, interior, {
                constraintMode: 'replay',
                interiorInsertionOrder: 'sum',
                retainReplayState: 'private',
                ...options
            })
        } catch (error) {
            assert.ok(error instanceof MeshingFailure, error)
            return { failure: error.message }
        }
    }
    const direct = withDirectInsertion(true, run)
    const general = withDirectInsertion(false, run)
    const published = run()
    assert.equal(general.counts.inserted, 0)
    for (const other of [general.result, published]) {
        assert.equal(direct.result.failure, other.failure)
        assert.deepEqual(direct.result.indices, other.indices)
        assert.deepEqual(direct.result.triangleOrders, other.triangleOrders)
    }
    if (direct.result.failure === undefined) {
        assert.deepEqual(snapshot(direct.result.replayState), snapshot(general.result.replayState))
    }
    return direct.counts
}

test('direct insertion leaves the same links, queue, elements and circle cells as the general cavity replay', () => {
    const random = randomSource(5)
    let inserted = 0
    for (let trial = 0; trial < 60; trial += 1) {
        const boundary = loop(6 + (trial % 30), () => 0.3 + 0.7 * random())
        const interior = Array.from({ length: trial * 4 }, () => [1.6 * random() - 0.8, 1.6 * random() - 0.8])
        inserted += assertSameTriangulation(boundary, interior).inserted
    }
    assert.ok(inserted > 2500, 'the scenario inserts through the direct path')
})

test('direct insertion agrees on cocircular, collinear and repeated nodes', () => {
    const square = [
        [0, 0],
        [4, 0],
        [8, 0],
        [8, 8],
        [0, 8],
        [0, 4]
    ]
    const grid = []
    for (let row = 0; row <= 8; row += 1) {
        for (let column = 0; column <= 8; column += 1) {
            // Border nodes lie on constrained links or repeat boundary nodes.
            grid.push([column, row])
        }
    }
    const counts = assertSameTriangulation(square, [...grid, ...grid.slice(10, 20)])
    assert.ok(counts.inserted > 40)
    assertSameTriangulation(square, grid.toReversed(), { interiorInsertionOrder: 'source' })
})

test('direct insertion agrees on a cavity beyond the first reference bucket count', () => {
    const counts = assertSameTriangulation(
        loop(240, () => 1),
        [
            [0, 0],
            [0.01, 0.02],
            [-0.3, 0.1]
        ]
    )
    assert.ok(counts.largestCavity > 101, `largest cavity ${counts.largestCavity}`)
})

test('direct insertion defers the same cavity links on loops that touch themselves', () => {
    const random = randomSource(8)
    const quarter = (value) => Math.round(value * 4) / 4
    let deferred = 0
    for (let trial = 0; trial < 300; trial += 1) {
        // Nodes on a coarse lattice repeat, and links of the loop overlap, so a cavity need not be star-shaped.
        const boundary = loop(5 + (trial % 20), () => 0.3 + 0.7 * random()).map((uv) => uv.map(quarter))
        const interior = Array.from({ length: 30 }, () => [quarter(2 * random() - 1), quarter(2 * random() - 1)])
        deferred += assertSameTriangulation(boundary, interior).deferred
    }
    assert.ok(deferred > 0, 'the scenario reaches the left-polygon remesh')
})

test('direct insertion agrees on fixed inner links and anisotropic predicate scales', () => {
    const random = randomSource(23)
    for (let trial = 0; trial < 20; trial += 1) {
        const outer = loop(12, () => 1)
        const inner = loop(5, () => 0.2 + 0.2 * random()).reverse()
        const boundary = [...outer, ...inner]
        const ring = (start, count) => Array.from({ length: count }, (unused, index) => [start + index, start + ((index + 1) % count)])
        const outerLinks = ring(0, outer.length)
        const constraintEdges = [...outerLinks, ...ring(outer.length, inner.length)]
        const interior = Array.from({ length: 40 }, () => [1.8 * random() - 0.9, 1.8 * random() - 0.9])
        assertSameTriangulation(boundary, interior, {
            constraintEdges,
            // Every second face keeps its inner wire as fixed links without a material side.
            constraintBoundaryEdges: trial % 2 === 0 ? constraintEdges : outerLinks,
            geometryScale: { rangeU: [-1, 1], rangeV: [-1, 1], deltaU: 1, deltaV: 10 ** -(trial % 5) }
        })
    }
})

test('an incremental cleanup after direct insertion removes the same links in the same order', () => {
    const random = randomSource(99)
    for (let trial = 0; trial < 12; trial += 1) {
        const boundary = loop(9 + trial, () => 0.5 + 0.5 * random())
        const interior = Array.from({ length: 30 }, () => [random() - 0.5, random() - 0.5])
        const constrainedEdges = BoundaryConstraintEdges.buildEdgeSet(boundary.length)
        /**
         * Inserts the interior nodes in small batches into a retained graph.
         * @param {boolean} tracked Whether emptied links are collected during each batch instead of searched afterwards.
         * @returns {object} Snapshot after every batch.
         */
        const run = (tracked) => {
            const base = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, [], {
                constraintMode: 'replay',
                retainReplayState: 'private'
            })
            const state = base.replayState
            const positions = [...base.positions, ...interior]
            state.computedCircleSelection.setPositions(positions)
            const snapshots = []
            for (let start = boundary.length; start < positions.length; start += 5) {
                if (tracked) {
                    assert.equal(LiveReplayCleanup.beginCleanup(state), true)
                }
                for (let index = start; index < Math.min(start + 5, positions.length); index += 1) {
                    ReplayBoundaryTriangles.insertReplayPoint(positions, positions, state, index, constrainedEdges)
                }
                assert.equal(LiveReplayCleanup.isTracking(state), tracked)
                ReplayInteriorInsertion.synchronizeStateToLiveTriangles(state)
                LiveReplayCleanup.endCleanup(state)
                snapshots.push(state.links.size, [...state.links.keys()], [...state.deletedLinkIds], state.nextLinkId)
            }
            return [...snapshots, snapshot(state)]
        }
        const complete = withDirectInsertion(false, () => run(false))
        const direct = withDirectInsertion(true, () => run(true))
        assert.ok(direct.counts.inserted > 10)
        assert.deepEqual(direct.result, complete.result)
        assert.deepEqual(withDirectInsertion(true, () => run(false)).result, complete.result)
        assert.deepEqual(withDirectInsertion(false, () => run(true)).result, complete.result)
    }
})
