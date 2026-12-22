import { ReplayPolygonPredicates } from '../../../src/mesh/sampler/bspline/polygons/simple-polygon-predicates.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Builds an independent polygon link registry and runs one reference decomposition step. */
function decompose(points) {
    const links = new Map()
    let nextId = 1
    /** Allocates a signed link while retaining the first stored orientation. */
    const allocate = (firstNode, lastNode) => {
        const key = ReplayPolygonPredicates.linkKey(firstNode, lastNode)
        let link = links.get(key)
        if (!link) {
            link = { id: nextId++, firstNode, lastNode }
            links.set(key, link)
        }
        return link.firstNode === firstNode ? link.id : -link.id
    }
    const polygon = points.map((point, index) => allocate(index, (index + 1) % points.length))
    const boxes = points.map((point, index) => ReplayPolygonPredicates.buildBox(point, points[(index + 1) % points.length]))
    return ReplayInteriorInsertion.decomposeOrderedSimplePolygon(polygon, boxes, points, links, allocate)
}

for (const size of [4, 40]) {
    test(`polygon pivots below the parameter tolerance are skipped at span ${size}`, () => {
        // Simple polygon decomposition compares perpendicular distance
        // against parameter tolerance, regardless of the polygon's extent.
        const points = [
            [0, 0],
            [size, 0],
            [size * 1.5, size],
            [-size * 0.25, 3.5e-10]
        ]
        assert.deepEqual(decompose(points).triangle, [0, 1, 2])
    })
}

test('polygon decomposition rejects a reference edge below the parameter tolerance', () => {
    assert.equal(
        decompose([
            [0, 0],
            [5e-10, 0],
            [4, 5],
            [0, 5]
        ]),
        null
    )
})

test('polygon pivot at the parameter tolerance remains eligible', () => {
    assert.deepEqual(
        decompose([
            [0, 0],
            [4, 0],
            [6, 4],
            [-1, 1e-9]
        ]).triangle,
        [0, 1, 3]
    )
})
