import assert from 'node:assert/strict'
import test from 'node:test'
import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'

/**
 * Reference key set built from the resolved pair list.
 * @param {number} boundaryCount Number of boundary vertices.
 * @param {unknown} constraintEdges Optional explicit pairs.
 * @returns {Set<string>} Keys in pair order.
 */
function referenceEdgeSet(boundaryCount, constraintEdges = null) {
    return new Set(
        BoundaryConstraintEdges.resolveEdgePairs(boundaryCount, constraintEdges).map(([first, second]) =>
            BoundaryConstraintEdges.edgeKey(first, second)
        )
    )
}

/**
 * Reference edge order built from the resolved pair list.
 * @param {number} boundaryCount Number of boundary vertices.
 * @param {unknown} constraintEdges Optional explicit pairs.
 * @param {'stored'|'boundary'} [orientationMode='stored'] Orientation mode.
 * @returns {Map<string, number[]>} Ordered pairs by key.
 */
function referenceEdgeOrder(boundaryCount, constraintEdges = null, orientationMode = 'stored') {
    const order = new Map()
    for (const [first, second] of BoundaryConstraintEdges.resolveEdgePairs(boundaryCount, constraintEdges)) {
        const follows = (first + 1) % boundaryCount === second
        const opposes = (second + 1) % boundaryCount === first
        order.set(
            BoundaryConstraintEdges.edgeKey(first, second),
            orientationMode === 'boundary' && opposes && !follows ? [second, first] : [first, second]
        )
    }
    return order
}

const sparseEdges = [
    [0, 1],
    [1, 2],
    [2, 3]
]
delete sparseEdges[1]

const explicitCases = [
    [
        [0, 1],
        [1, 2],
        [2, 0]
    ],
    [
        [1, 0],
        [2, 1],
        [0, 2]
    ],
    [
        [0, 1],
        [1, 0],
        [0, 1]
    ],
    [
        [2, 1],
        [1, 2],
        [3, 0],
        [0, 3]
    ],
    [
        [0, 0],
        [1, 1]
    ],
    [
        [0, 9],
        [9, 0],
        [-1, 2],
        [2, -1]
    ],
    [
        ['0', '1'],
        ['2', 1],
        [1.5, 2],
        [Number.NaN, 1],
        [null, 1],
        [undefined, 2],
        [true, 2]
    ],
    [null, undefined, 5, 'ab', [], [1], [1, 2, 3], { 0: 2, 1: 3 }],
    sparseEdges,
    [
        [3, 1],
        [1, 3],
        [0, 2]
    ],
    [
        [4, 0],
        [0, 4],
        [3, 4],
        [4, 3],
        [1, 0]
    ]
]

test('constraint edge builders match the resolved pair list for explicit edges', () => {
    for (const edges of explicitCases) {
        for (const count of [0, 1, 2, 3, 4, 5, 8, 2.5, Number.NaN, -3]) {
            const expectedSet = referenceEdgeSet(count, edges)
            assert.deepStrictEqual([...BoundaryConstraintEdges.buildEdgeSet(count, edges)], [...expectedSet])
            for (const mode of ['stored', 'boundary', undefined]) {
                const expectedOrder = mode === undefined ? referenceEdgeOrder(count, edges) : referenceEdgeOrder(count, edges, mode)
                const actualOrder =
                    mode === undefined
                        ? BoundaryConstraintEdges.buildEdgeOrder(count, edges)
                        : BoundaryConstraintEdges.buildEdgeOrder(count, edges, mode)
                assert.deepStrictEqual([...actualOrder.entries()], [...expectedOrder.entries()])
            }
        }
    }
})

test('constraint edge builders match the closed loop for absent or empty edges', () => {
    for (const edges of [null, undefined, [], 'ab', { length: 2 }]) {
        for (const count of [0, 1, 2, 3, 7, 33, 2.5, 0.9, Number.NaN, -3, '4', undefined]) {
            assert.deepStrictEqual([...BoundaryConstraintEdges.buildEdgeSet(count, edges)], [...referenceEdgeSet(count, edges)])
            for (const mode of ['stored', 'boundary']) {
                assert.deepStrictEqual(
                    [...BoundaryConstraintEdges.buildEdgeOrder(count, edges, mode).entries()],
                    [...referenceEdgeOrder(count, edges, mode).entries()]
                )
            }
        }
    }
    assert.deepStrictEqual([...BoundaryConstraintEdges.buildEdgeSet(3)], ['0,1', '1,2', '0,2'])
    assert.deepStrictEqual(
        [...BoundaryConstraintEdges.buildEdgeOrder(3).entries()],
        [
            ['0,1', [0, 1]],
            ['1,2', [1, 2]],
            ['0,2', [2, 0]]
        ]
    )
})

test('boundary orientation reverses only edges that oppose the traversal', () => {
    const edges = [
        [1, 0],
        [1, 2],
        [0, 3],
        [2, 3]
    ]
    assert.deepStrictEqual(
        [...BoundaryConstraintEdges.buildEdgeOrder(4, edges, 'boundary').entries()],
        [
            ['0,1', [0, 1]],
            ['1,2', [1, 2]],
            ['0,3', [3, 0]],
            ['2,3', [2, 3]]
        ]
    )
    assert.deepStrictEqual([...BoundaryConstraintEdges.buildEdgeOrder(4, edges, 'stored').values()], edges)
    // With two vertices an edge both follows and opposes the traversal and keeps its stored direction.
    assert.deepStrictEqual([...BoundaryConstraintEdges.buildEdgeOrder(2, [[1, 0]], 'boundary').values()], [[1, 0]])
})

test('ordered pairs are new arrays and a repeated key keeps its first position', () => {
    const edges = [
        [0, 1],
        [1, 2],
        [1, 0]
    ]
    const order = BoundaryConstraintEdges.buildEdgeOrder(3, edges)
    assert.deepStrictEqual(
        [...order.entries()],
        [
            ['0,1', [1, 0]],
            ['1,2', [1, 2]]
        ]
    )
    for (const pair of order.values()) {
        assert.equal(edges.includes(pair), false)
    }
    const again = BoundaryConstraintEdges.buildEdgeOrder(3, edges)
    assert.notEqual(again.get('1,2'), order.get('1,2'))
    order.get('1,2')[0] = 7
    assert.deepStrictEqual(again.get('1,2'), [1, 2])
    assert.deepStrictEqual(edges, [
        [0, 1],
        [1, 2],
        [1, 0]
    ])
})
