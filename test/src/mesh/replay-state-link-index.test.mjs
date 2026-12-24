import { BoundaryConstraintEdges, ReplayLinkIndex } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { ReplayBoundaryTriangles } from '../../../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import { buildCircleSelector } from '../helpers/circle-selector.mjs'
import { countReads } from '../helpers/counted-reads.mjs'
import { ReplayTriangles } from '../../../src/mesh/sampler/bspline/polygons/cavity-state.mjs'
import { ReplayStateExport } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'



const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Creates one compatibility-shaped empty replay state.
 *
 * @returns {object} Empty replay state without derived own properties.
 */
function createReplayState() {
    return {
        links: new Map(),
        linkIdsByKey: new Map(),
        nodeLinks: new Map(),
        triangles: new Map(),
        deletedLinkIds: [],
        nextLinkId: 1,
        nextTriangleId: 1,
        computedCircleSelection: null
    }
}

/**
 * Copies a replay state into an independent graph addressed by endpoint-pair keys.
 *
 * @param {object} replayState Replay state whose links are read in insertion order.
 * @returns {{links: Map<string, object>, edgesByNode: Map<number, string[]>, trianglesByEdge: Map<string, number[]>}} Independent link graph.
 */
function copyEndpointGraph(replayState) {
    const links = new Map()
    const edgesByNode = new Map()
    const trianglesByEdge = new Map()
    for (const { id, firstNode, lastNode, frontier, fixed, triangleIds } of replayState.links.values()) {
        const key = BoundaryConstraintEdges.edgeKey(firstNode, lastNode)
        links.set(key, { id, firstNode, lastNode, frontier, fixed })
        trianglesByEdge.set(key, triangleIds.slice())
        for (const node of new Set([firstNode, lastNode])) {
            edgesByNode.set(node, [...(edgesByNode.get(node) ?? []), key])
        }
    }
    return { links, edgesByNode, trianglesByEdge }
}

test('indexes replay links numerically without changing the replay-state shape', () => {
    const replayState = createReplayState()
    const expectedKeys = Object.keys(replayState)

    const forwardInfo = ReplayTriangles.ensureLink(replayState, 7, 3, false)
    const reverseInfo = ReplayTriangles.ensureLink(replayState, 3, 7, true)

    assert.equal(forwardInfo, 1)
    assert.equal(reverseInfo, -1)
    assert.equal(ReplayLinkIndex.resolveId(replayState, 7, 3), 1)
    assert.equal(ReplayLinkIndex.resolveId(replayState, 3, 7), 1)
    assert.equal(replayState.links.get(1).frontier, true)
    assert.deepEqual(Object.keys(replayState), expectedKeys)
})

test('repairs a missing or stale numeric replay-link entry from authoritative maps', () => {
    const replayState = createReplayState()
    replayState.links.set(5, {
        id: 5,
        firstNode: 2,
        lastNode: 9,
        frontier: false,
        triangleIds: []
    })
    replayState.linkIdsByKey.set(BoundaryConstraintEdges.edgeKey(2, 9), 5)

    assert.equal(ReplayLinkIndex.resolveId(replayState, 2, 9), 5)
    replayState.links.delete(5)
    replayState.linkIdsByKey.delete(BoundaryConstraintEdges.edgeKey(2, 9))
    assert.equal(ReplayLinkIndex.resolveId(replayState, 2, 9), undefined)

    replayState.links.set(6, {
        id: 6,
        firstNode: 2,
        lastNode: 9,
        frontier: false,
        triangleIds: []
    })
    replayState.linkIdsByKey.set(BoundaryConstraintEdges.edgeKey(2, 9), 6)
    assert.equal(ReplayLinkIndex.resolveId(replayState, 9, 2), 6)
})

test('unregisters removed links and preserves deleted-id reuse', () => {
    const replayState = createReplayState()
    ReplayLinkIndex.rebuild(replayState)
    const removedId = ReplayTriangles.ensureLink(replayState, 0, 1, false)

    ReplayLinks.removeLink(replayState, removedId)
    assert.equal(ReplayLinkIndex.resolveId(replayState, 0, 1), undefined)

    const reusedId = ReplayTriangles.ensureLink(replayState, 2, 3, false)
    assert.equal(reusedId, removedId)
    assert.equal(ReplayLinkIndex.resolveId(replayState, 2, 3), removedId)
})

test('routes replay link creation through numeric lookup and registration', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/cavity-state.mjs'),
        'utf8'
    )
    const startIndex = source.indexOf('static ensureLink')
    const endIndex = source.indexOf('static addTriangleFromNodes', startIndex)

    assert.ok(startIndex >= 0 && endIndex > startIndex, 'Expected replay link creation source')
    const ensureSource = source.slice(startIndex, endIndex)
    assert.match(ensureSource, /ReplayLinkIndex\.resolveId\s*\(/)
    assert.match(ensureSource, /ReplayLinkIndex\.register\s*\(/)
    assert.doesNotMatch(ensureSource, /linkIdsByKey\.get\s*\(/)
})

test('unregisters derived replay links before authoritative deletion', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/link-replay.mjs'),
        'utf8'
    )
    const startIndex = source.indexOf('static #removeLink')
    const endIndex = source.indexOf('\n}', startIndex)

    assert.ok(startIndex >= 0 && endIndex > startIndex, 'Expected replay link deletion source')
    const deletionSource = source.slice(startIndex, endIndex)
    const unregisterIndex = deletionSource.indexOf('ReplayLinkIndex.unregister(replayState, link)')
    const deleteIndex = deletionSource.indexOf('replayState.links.delete(edgeId)')
    assert.ok(unregisterIndex >= 0 && deleteIndex > unregisterIndex, 'Derived lookup must be cleared before authoritative deletion')
})

test('rebuilds derived replay lookup after empty creation, clone, and remap', async () => {
    const boundarySource = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'),
        'utf8'
    )
    const insertionSource = await readFile(
        path.join(
            repoRoot,
            'src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
        ),
        'utf8'
    )

    const emptyStart = boundarySource.indexOf('static #createEmptyReplayState')
    const emptyEnd = boundarySource.indexOf('\n    }', emptyStart)
    assert.match(boundarySource.slice(emptyStart, emptyEnd), /ReplayLinkIndex\.rebuild\s*\(/)

    const cloneStart = insertionSource.indexOf('static #cloneReplayTriangulationState')
    const cloneEnd = insertionSource.indexOf('/**', cloneStart)
    assert.match(insertionSource.slice(cloneStart, cloneEnd), /ReplayLinkIndex\.rebuild\s*\(clonedState\)/)

    const remapSource = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/link-replay.mjs'),
        'utf8'
    )
    const remapStart = remapSource.indexOf('static apply')
    const remapEnd = remapSource.indexOf('\n    }', remapStart)
    // The remap keeps the source graph's ownership: a private graph stays unpublished.
    assert.match(remapSource.slice(remapStart, remapEnd), /ReplayLinkIndex\.rebuild\s*\(replayState, owned\)/)
})

test('reference circle selector clones maps shallowly and isolates mutations in either branch', () => {
    const selector = buildCircleSelector(
        [[0, 0], [2, 0], [0, 2], [2, 2]],
        [{ id: 7, nodes: [0, 1, 2] }, { id: 11, nodes: [1, 3, 2] }]
    )
    const point = [1, 1]
    assert.deepEqual(selector.selectTriangleIds(point), [11, 7], 'Circle selection must keep reference newest-first order')

    const clone = selector.clone()
    assert.notEqual(clone.cells, selector.cells)
    assert.notEqual(clone.circles, selector.circles)
    for (const [key, list] of selector.cells) {
        assert.equal(clone.cells.get(key), list, 'Cloning must share untouched cell lists')
    }
    for (const [id, circle] of selector.circles) {
        assert.equal(clone.circles.get(id), circle, 'Cloning must share untouched circle records, centers and node arrays')
    }

    selector.bindTriangleNodes(17, [0, 1, 3])
    assert.deepEqual(selector.selectTriangleIds(point), [17, 11, 7])
    assert.deepEqual(clone.selectTriangleIds(point), [11, 7], 'Mutating the original must not append into cloned cell lists')
    for (const [key, list] of clone.cells) {
        assert.notEqual(selector.cells.get(key), list)
        assert.deepEqual(list, [7, 11])
    }

    clone.bindTriangleNodes(19, [0, 2, 3])
    assert.deepEqual(clone.selectTriangleIds(point), [19, 11, 7])
    assert.deepEqual(selector.selectTriangleIds(point), [17, 11, 7], 'Mutating the clone must not append into original cell lists')

    clone.deleteTriangle(7)
    assert.notEqual(clone.circles.get(7), selector.circles.get(7))
    assert.equal(clone.circles.get(7).center, selector.circles.get(7).center)
    assert.equal(clone.circles.get(7).nodes, selector.circles.get(7).nodes)
    assert.equal(clone.circles.get(7).radius, -1)
    assert.ok(selector.circles.get(7).radius > 0)
    assert.equal(clone.circles.get(11), selector.circles.get(11), 'Unmodified circle records must remain shared')
    assert.deepEqual(clone.selectTriangleIds(point), [19, 11], 'Selection must lazily purge a deleted circle')
    assert.deepEqual(selector.selectTriangleIds(point), [17, 11, 7], 'A clone purge must leave the original cell lists intact')

    selector.deleteTriangle(11)
    assert.ok(clone.circles.get(11).radius > 0)
    assert.deepEqual(selector.selectTriangleIds(point), [17, 7])
    assert.deepEqual(clone.selectTriangleIds(point), [19, 11], 'An original purge must leave the clone cell lists intact')

    const fork = clone.clone()
    for (const [key, list] of clone.cells) assert.equal(fork.cells.get(key), list)
    clone.bindTriangleNodes(23, [0, 1, 2])
    assert.deepEqual(clone.selectTriangleIds(point), [23, 19, 11])
    assert.deepEqual(fork.selectTriangleIds(point), [19, 11], 'Cloning a previously mutated branch must restore mutation isolation')
})

test('replay-state remapping consumes the position compaction index without rescanning triangles', async () => {
    const insertionSource = await readFile(
        path.join(
            repoRoot,
            'src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
        ),
        'utf8'
    )
    const remapModuleSource = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/link-replay.mjs'),
        'utf8'
    )
    const remapStart = remapModuleSource.indexOf('static apply')
    const remapEnd = remapModuleSource.indexOf('\n    }', remapStart)
    const remapSource = remapModuleSource.slice(remapStart, remapEnd)

    assert.match(insertionSource, /DelaunayTriangles\.compactPositions\(positions, finalizedTriangles, positionRemap\)/)
    assert.match(remapSource, /positionRemap\.usedIndices/)
    assert.match(remapSource, /positionRemap\.remappedIndices/)
    assert.doesNotMatch(remapSource, /triangles\.flat\(\)|new Set\(|\.sort\(/)
})

test('bulk replay construction preserves reference link and triangle allocation order', () => {
    const triangles = [
        [0, 1, 2],
        [2, 1, 3],
        [0, 2, 4]
    ]
    const constrainedEdges = new Set([BoundaryConstraintEdges.edgeKey(0, 1), BoundaryConstraintEdges.edgeKey(1, 3), BoundaryConstraintEdges.edgeKey(4, 0)])
    const boundaryEdgeOrder = new Map([
        [BoundaryConstraintEdges.edgeKey(4, 0), [4, 0]],
        [BoundaryConstraintEdges.edgeKey(0, 1), [0, 1]],
        [BoundaryConstraintEdges.edgeKey(1, 3), [1, 3]]
    ])
    const replayFreeLinks = new Map([[BoundaryConstraintEdges.edgeKey(5, 6), [5, 6]]])

    const replayState = ReplayTriangles.createState(triangles, constrainedEdges, replayFreeLinks, [7, 3, 7], boundaryEdgeOrder)

    assert.deepEqual(
        [...replayState.links].map(([id, link]) => [id, link.firstNode, link.lastNode, link.frontier, link.triangleIds]),
        [
            [1, 4, 0, true, [8]],
            [2, 0, 1, true, [7]],
            [3, 1, 3, true, [3]],
            [4, 1, 2, false, [7, 3]],
            [5, 2, 0, false, [7, 8]],
            [6, 3, 2, false, [3]],
            [7, 2, 4, false, [8]],
            [8, 5, 6, false, []]
        ]
    )
    assert.deepEqual(
        [...replayState.triangles].map(([id, triangle]) => [id, triangle.edgeIds, triangle.edgeOrientations]),
        [
            [7, [2, 4, 5], [true, true, true]],
            [3, [4, 3, 6], [false, true, true]],
            [8, [5, 7, 1], [false, true, true]]
        ]
    )
    assert.deepEqual(ReplayStateExport.exportTriangulation(replayState), {
        triangles: [
            [2, 1, 3],
            [0, 1, 2],
            [0, 2, 4]
        ],
        triangleOrders: [3, 7, 8]
    })
    assert.equal(replayState.nextLinkId, 9)
    assert.equal(replayState.nextTriangleId, 9)
})

test('builds high-degree replay node adjacency without quadratic link scans', () => {
    const linkCount = 2000
    const replayState = createReplayState()
    const counter = { reads: 0 }
    replayState.nodeLinks.set(0, countReads([], counter))
    for (let node = 1; node <= linkCount; node += 1) {
        ReplayTriangles.ensureLink(replayState, 0, node, false)
    }
    const { reads } = counter

    assert.equal(replayState.links.size, linkCount)
    assert.equal(replayState.nodeLinks.get(0).length, linkCount)
    assert.deepEqual([...replayState.nodeLinks.get(0)].slice(0, 3), [1, 2, 3])
    assert.ok(reads < 10 * linkCount, `Expected a few reads of the list for each link, received ${reads / linkCount}`)
})

test('lists a link once at each of its nodes, also one that joins a node to itself and one that reuses an ID', () => {
    const replayState = createReplayState()
    const loop = ReplayTriangles.ensureLink(replayState, 3, 3, false)
    const removed = ReplayTriangles.ensureLink(replayState, 3, 4, false)
    const kept = ReplayTriangles.ensureLink(replayState, 5, 3, false)
    assert.deepEqual([...replayState.nodeLinks.get(3)], [loop, removed, kept])

    ReplayLinks.removeLink(replayState, removed)
    assert.equal(ReplayTriangles.ensureLink(replayState, 3, 6, false), removed)
    assert.deepEqual([...replayState.nodeLinks.get(3)], [loop, kept, removed])
    assert.deepEqual([...replayState.nodeLinks.get(6)], [removed])
    assert.equal(replayState.nodeLinks.has(4), false)
})

test('live frontier walks read current adjacency, reused link IDs and incident triangles in allocation order', () => {
    const points = [[0, 0], [2, 0], [2, 2], [0, 2], [3, 1], [4, 2]]
    const constraints = new Set([[0, 1], [1, 2], [2, 3], [3, 0], [1, 4]].map(([a, b]) => BoundaryConstraintEdges.edgeKey(a, b)))
    const state = ReplayTriangles.createState([[0, 1, 2], [0, 2, 3]], constraints)
    const discarded = ReplayTriangles.ensureLink(state, 1, 5, false)
    ReplayLinks.removeLink(state, discarded)
    assert.equal(ReplayTriangles.ensureLink(state, 1, 4, true), discarded)
    ReplayTriangles.addTriangleFromNodes(state, [2, 1, 4], constraints)

    const snapshot = copyEndpointGraph(state)
    const skipped = new Set([state.linkIdsByKey.get(BoundaryConstraintEdges.edgeKey(1, 2))])
    for (const edge of [[0, 1], [1, 0], [1, 2], [2, 1], [1, 4], [4, 1], [0, 5]]) {
        for (const exclusions of [null, skipped]) {
            assert.deepEqual(
                ReplayLinks.collectLeftPolygonVerticesFromMesh(points, state, constraints, edge, exclusions),
                ReplayLinks.collectLeftPolygonVerticesFromMesh(points, snapshot, constraints, edge, exclusions)
            )
        }
    }
})

test('compatibility edge-info insertion retains caller-array ownership', async () => {
    const replayState = createReplayState()
    const edgeIds = [
        ReplayTriangles.ensureLink(replayState, 0, 1, false),
        ReplayTriangles.ensureLink(replayState, 1, 2, false),
        ReplayTriangles.ensureLink(replayState, 2, 0, false)
    ]
    const orientations = [true, true, true]
    const triangleId = ReplayTriangles.addTriangleFromEdgeInfos(replayState, edgeIds, orientations)

    edgeIds[0] = 99
    orientations[0] = false
    assert.deepEqual(replayState.triangles.get(triangleId).edgeIds, [1, 2, 3])
    assert.deepEqual(replayState.triangles.get(triangleId).edgeOrientations, [true, true, true])
})

test('attaches replay triangles without transient mapped edge arrays', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/cavity-state.mjs'),
        'utf8'
    )
    const startIndex = source.indexOf('static addTriangleFromNodes')

    assert.ok(startIndex >= 0, 'Expected replay triangle attachment functions')
    // The attachment helpers are the last methods of this module.
    const attachmentSource = source.slice(startIndex)
    assert.match(attachmentSource, /ReplayTriangles\.addTriangleFromEdgeValues\s*\(/)
    assert.doesNotMatch(attachmentSource, /edgeInfos\s*=\s*\[/)
    assert.doesNotMatch(attachmentSource, /edgeInfos\.map\s*\(/)
    assert.doesNotMatch(attachmentSource, /edgeIds\.slice\s*\(|edgeOrientations\.slice\s*\(/)
})

test('publishes reference live-link keys in allocation order and preserves independent diagnostic edits', () => {
    const edgePairs = [
        [0, 1],
        [65536, 65537],
        [0, 65537],
        [65536, 1],
        [2 ** 26 - 1, 2 ** 26],
        [2 ** 26, 2 ** 26 + 1],
        [2 ** 32 - 2, 7]
    ]
    const state = ReplayTriangles.createPrivateState([], new Set())
    const ids = edgePairs.map(([first, last]) => ReplayTriangles.ensureLink(state, first, last, false))
    assert.deepEqual(ids, [1, 2, 3, 4, 5, 6, 7])
    for (const [offset, [first, last]] of edgePairs.entries()) {
        assert.equal(ReplayTriangles.ensureLink(state, last, first, false), -ids[offset])
    }
    ReplayLinks.removeLink(state, ids[1])
    assert.equal(ReplayTriangles.ensureLink(state, 5, 6, false), ids[1])
    assert.equal(state.linkIdsByKey.size, 0)

    const published = ReplayLinkIndex.release(state)
    const map = Object.getOwnPropertyDescriptor(published, 'linkIdsByKey')
    assert.equal(map.writable, true)
    assert.equal(Object.getPrototypeOf(map.value), Map.prototype)
    assert.deepEqual(
        [...map.value],
        [...edgePairs.entries()].filter(([offset]) => offset !== 1)
            .map(([offset, endpoints]) => [BoundaryConstraintEdges.edgeKey(...endpoints), ids[offset]])
            .concat([[BoundaryConstraintEdges.edgeKey(5, 6), ids[1]]])
    )
    assert.deepEqual([...structuredClone(published).linkIdsByKey], [...map.value])

    published.links = new Map(published.links)
    published.links.delete(ids[0])
    assert.equal(ReplayLinkIndex.resolveId(published, 0, 1), undefined)
    assert.equal(map.value.get(BoundaryConstraintEdges.edgeKey(0, 1)), ids[0])

    const replaced = ReplayTriangles.createState([], new Set())
    ReplayTriangles.ensureLink(replaced, 2, 3, false)
    replaced.links.set(1, { id: 1, firstNode: 8, lastNode: 9, frontier: false, triangleIds: [] })
    assert.equal(ReplayLinkIndex.resolveId(replaced, 2, 3), 1)
    assert.equal(ReplayLinkIndex.resolveId(replaced, 9, 8), 1)
    assert.deepEqual([...replaced.linkIdsByKey], [[BoundaryConstraintEdges.edgeKey(2, 3), 1]])
})

test('a triangle-only reference replay retains the complete mesh and a requested journal remains mutable', () => {
    const boundary = [[0, 0], [4, 0], [5, 2], [4, 4], [0, 4]]
    const interior = [[1, 1], [2.5, 2.1], [1.5, 3]]
    const options = { constraintMode: 'replay', boundaryInsertionOrder: 'sum', collectReplayOutcomes: true, collectReplayDetails: true }
    const full = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, interior, options)
    const triangles = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, interior, { ...options, retainReplayState: false })
    assert.deepEqual(triangles, { ...full, replayState: undefined })
    const map = Object.getOwnPropertyDescriptor(full.replayState, 'linkIdsByKey')
    assert.equal(Object.getPrototypeOf(map.value), Map.prototype)
    const extra = ReplayTriangles.ensureLink(full.replayState, 200, 201, false)
    assert.equal(map.value.get(BoundaryConstraintEdges.edgeKey(201, 200)), extra)
    ReplayLinks.removeLink(full.replayState, extra)
    assert.equal(map.value.has(BoundaryConstraintEdges.edgeKey(201, 200)), false)
})

test('frontier links keep the stored loop order for every loop shape and start corner', () => {
    const rectangle = [[0, 0], [2, 0], [5, 0], [5, 1], [5, 3], [1, 3], [0, 3], [0, 2]]
    const loops = { rectangle, sheared: rectangle.map(([u, v]) => [u + 0.3 * v, v]), notched: rectangle.with(1, [2, 1]) }
    for (const [name, loop] of Object.entries(loops)) {
        for (let start = 0; start < loop.length; start += 1) {
            const boundary = [...loop.slice(start), ...loop.slice(0, start)]
            const { replayState } = ReplayBoundaryTriangles.buildBaseTriangulation(boundary, boundary)
            // Mesh initialization registers one link per polygon segment while it walks the wire.
            const frontier = [...replayState.links.values()].filter((link) => link.id <= boundary.length)
            assert.deepEqual(
                frontier.sort((first, second) => first.id - second.id).map((link) => [link.firstNode, link.lastNode]),
                boundary.map((_, index) => [index, (index + 1) % boundary.length]),
                `${name} loop from corner ${start}`
            )
        }
    }
})
