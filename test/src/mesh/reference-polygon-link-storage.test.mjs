import { ReplayFrontierCuts } from '../../../src/mesh/sampler/bspline/polygons/replay-polygon-frontier-cuts.mjs'
import { ReplayPolygonPredicates } from '../../../src/mesh/sampler/bspline/polygons/simple-polygon-predicates.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { IndexedLinkMap } from '../../../src/mesh/sampler/bspline/polygons/indexed-link-map.mjs'

for (const deletedId of [1, 2, 3]) {
    test(`a collected polygon keeps indexed link ${deletedId} after cleanup removes its domain membership`, () => {
        const points = [
            [0, 0],
            [4, 0],
            [1, 3]
        ]
        const links = new IndexedLinkMap()
        const linkIdsByKey = new Map()
        for (let index = 0; index < 3; index += 1) {
            const firstNode = index
            const lastNode = (index + 1) % 3
            const id = index + 1
            links.set(id, { id, firstNode, lastNode, frontier: false, triangleIds: [] })
            linkIdsByKey.set(firstNode < lastNode ? `${firstNode},${lastNode}` : `${lastNode},${firstNode}`, id)
        }
        const state = { links, linkIdsByKey }
        const retained = ReplayFrontierCuts.retainPolygonLinkInfos(state, [0, 1, 2])
        links.delete(deletedId)
        const triangles = []
        /** A saved elementary polygon must not allocate substitute boundary links. */
        const allocate = () => assert.fail('A retained polygon boundary link was recreated')
        /** Records the actual indexed links consumed by reference elementary meshing. */
        const addTriangle = (nodes, linkInfos) => triangles.push({ nodes, linkInfos })
        ReplayFrontierCuts.meshPolygonWithFrontierCuts(state, points, [0, 1, 2], allocate, addTriangle, null, retained)
        assert.deepEqual(triangles, [{ nodes: [0, 1, 2], linkInfos: [1, 2, 3] }])
        assert.equal(links.has(deletedId), false)
        assert.equal(links.get(deletedId).deleted, true)
        assert.equal(links.size, 2)
    })
}

for (const originY of [0, 1, 16]) {
    test(`polygon intersection uses stored link direction at ordinate ${originY}`, () => {
        const points = [
            [1, originY + 4e-10],
            [2, originY + 4e-10],
            [0, originY + 1e-10],
            [3, originY]
        ]
        const links = new Map([
            [1, { id: 1, firstNode: 1, lastNode: 0 }],
            [2, { id: 2, firstNode: 3, lastNode: 2 }],
            [3, { id: 3, firstNode: 0, lastNode: 2 }]
        ])
        const boxes = [
            [1, 0],
            [3, 2],
            [0, 2]
        ].map(([first, last]) => ReplayPolygonPredicates.buildBox(points[first], points[last]))
        // The polygon splitter retrieves the stored edge by its unsigned index before checking
        // segment intersections. A reversed polygon occurrence must retain that stored direction.
        for (const direction of [1, -1]) {
            assert.equal(ReplayPolygonPredicates.linkIntersectsBoundary(points, [1, direction * 2, 3], boxes, links, 0, 1, 2), true)
        }
    })
}

test('clearing a mesh domain releases deleted indexed slots before ID reuse', () => {
    const links = new IndexedLinkMap()
    for (const id of [1, 1024, 65536]) {
        links.set(id, { id, firstNode: 1, lastNode: 2, frontier: true, triangleIds: [3] })
        links.delete(id)
        assert.equal(links.get(id).deleted, true)
    }
    links.clear()
    for (const id of [1, 1024, 65536]) {
        assert.equal(links.get(id), undefined)
        assert.equal(links.has(id), false)
        const replacement = { id, firstNode: 4, lastNode: 5, frontier: false, triangleIds: [] }
        links.set(id, replacement)
        assert.equal(links.get(id), replacement)
        assert.equal(links.has(id), true)
        assert.equal(replacement.deleted, false)
    }
})
