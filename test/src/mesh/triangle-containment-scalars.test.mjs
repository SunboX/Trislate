import assert from 'node:assert/strict'
import test from 'node:test'
import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'

/**
 * Triangle containment baseline that stores all intermediate values in a list.
 * @param {number[][]} positions UV positions.
 * @param {number[]} triangle Node triplet.
 * @param {number[]} point Inserted UV.
 * @param {Set<string>} constrainedEdges Constrained edge keys.
 * @param {object} [options={}] Containment options.
 * @returns {object} Classification record.
 */
function referenceClassification(positions, triangle, point, constrainedEdges, options = {}) {
    const trianglePoints = triangle.map((index) => positions[index])
    const distances = []
    const edgeLengthSquared = []
    let edgeOn = 0
    let minDistanceSquared = Number.POSITIVE_INFINITY
    for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
        const first = trianglePoints[edgeIndex]
        const second = trianglePoints[(edgeIndex + 1) % 3]
        const edgeU = second[0] - first[0]
        const edgeV = second[1] - first[1]
        const lengthSquared = edgeU * edgeU + edgeV * edgeV
        if (lengthSquared <= 1e-18) {
            return { contains: false, outcome: 'inserted', edge: null }
        }
        const signedDistance = edgeU * (point[1] - first[1]) - edgeV * (point[0] - first[0])
        const distanceSquared = (signedDistance * signedDistance) / lengthSquared
        distances.push(signedDistance)
        edgeLengthSquared.push(lengthSquared)
        if (distanceSquared < minDistanceSquared) {
            minDistanceSquared = distanceSquared
            edgeOn = edgeIndex
        }
    }
    const replayTolerance = Number.isFinite(options?.squaredTolerance) ? options.squaredTolerance : 1e-12
    if (!distances.every((value) => value >= 0)) {
        return { contains: false, outcome: 'inserted', edge: null }
    }
    const orientedEdgeDistance = distances[edgeOn]
    const edge = [triangle[edgeOn], triangle[(edgeOn + 1) % 3]]
    const liveLink = options?.links?.get(options?.edgeIds?.[edgeOn])
    const isBoundaryEdge = liveLink ? liveLink.frontier : constrainedEdges.has(BoundaryConstraintEdges.edgeKey(edge[0], edge[1]))
    const isFreeVertex = options?.vertexMovability !== 'frontier'
    if (minDistanceSquared > replayTolerance) {
        if (isFreeVertex && isBoundaryEdge && orientedEdgeDistance < edgeLengthSquared[edgeOn] / 5) {
            return { contains: true, outcome: 'skipped_frontier', edge }
        }
        return { contains: true, outcome: 'inserted', edge: null }
    }
    if (isBoundaryEdge) {
        return { contains: false, outcome: 'inserted', edge }
    }
    return { contains: true, strictContains: true, outcome: 'touches_free_edge', edge }
}

/**
 * Creates a deterministic generator of values in [0, 1).
 * @param {number} seed Integer seed.
 * @returns {function(): number} Generator.
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

/**
 * Asserts that both classifications agree in values, field order and edge ownership.
 * @param {object} actual Classification under test.
 * @param {object} expected Reference classification.
 * @param {string} label Case description.
 * @returns {void}
 */
function assertSameClassification(actual, expected, label) {
    assert.deepStrictEqual(actual, expected, label)
    assert.deepStrictEqual(Object.keys(actual), Object.keys(expected), label)
}

/**
 * Asserts that the classification under test equals the list-based reference for every option variant and constraint set.
 * @param {number[][]} positions UV positions.
 * @param {number[]} triangle Node triplet.
 * @param {number[]} point Inserted UV.
 * @param {Set<string>[]} constrainedSets Constrained edge-key sets to classify against, one run per set.
 * @param {string} label Case description.
 * @returns {void}
 */
function assertMatchesReferenceForEveryVariant(positions, triangle, point, constrainedSets, label) {
    for (const constrained of constrainedSets) {
        for (const options of optionVariants) {
            const expected = referenceClassification(positions, triangle, point, constrained, options ?? undefined)
            const actual =
                options === undefined
                    ? ReplayLinks.classifyTriangleContainment(positions, triangle, point, constrained)
                    : ReplayLinks.classifyTriangleContainment(positions, triangle, point, constrained, options)
            assertSameClassification(actual, expected, label)
        }
    }
}

const optionVariants = [
    undefined,
    null,
    {},
    { vertexMovability: 'frontier' },
    { vertexMovability: 'free', squaredTolerance: 1e-6 },
    { squaredTolerance: Number.NaN },
    { squaredTolerance: 0 },
    { squaredTolerance: Number.POSITIVE_INFINITY },
    {
        edgeIds: [1, 2, 3],
        links: new Map([
            [1, { frontier: true }],
            [2, { frontier: false }],
            [3, { frontier: true }]
        ])
    },
    { edgeIds: [1, 2, 3], links: new Map([[2, { frontier: true }]]), vertexMovability: 'frontier' },
    { edgeIds: [1], links: new Map() },
    { links: new Map([[undefined, { frontier: true }]]) }
]

test('scalar containment classification matches the list-based reference on random triangles', () => {
    const random = createRandom(20261203)
    let outcomes = new Set()
    for (let round = 0; round < 4000; round++) {
        const positions = [0, 1, 2, 3].map(() => [random() * 4 - 2, random() * 4 - 2])
        const triangle = round % 2 === 0 ? [0, 1, 2] : [3, 1, 0]
        const [first, second, third] = triangle.map((index) => positions[index])
        const weight = random()
        const candidates = [
            [random() * 4 - 2, random() * 4 - 2],
            [(first[0] + second[0] + third[0]) / 3, (first[1] + second[1] + third[1]) / 3],
            [first[0] + (second[0] - first[0]) * weight, first[1] + (second[1] - first[1]) * weight],
            [second[0] + (third[0] - second[0]) * weight, second[1] + (third[1] - second[1]) * weight],
            [third[0] + (first[0] - third[0]) * weight, third[1] + (first[1] - third[1]) * weight],
            [first[0] + (second[0] - first[0]) * weight + 1e-7, first[1] + (second[1] - first[1]) * weight + 1e-7],
            first.slice()
        ]
        const constrained = new Set(
            [
                [triangle[0], triangle[1]],
                [triangle[1], triangle[2]],
                [triangle[2], triangle[0]]
            ]
                .filter(() => random() < 0.5)
                .map(([a, b]) => BoundaryConstraintEdges.edgeKey(a, b))
        )
        const options = optionVariants[round % optionVariants.length]
        for (const point of candidates) {
            for (const nodes of [triangle, [triangle[0], triangle[2], triangle[1]]]) {
                const expected = referenceClassification(positions, nodes, point, constrained, options ?? undefined)
                const actual =
                    options === undefined
                        ? ReplayLinks.classifyTriangleContainment(positions, nodes, point, constrained)
                        : ReplayLinks.classifyTriangleContainment(positions, nodes, point, constrained, options)
                assertSameClassification(actual, expected, `round ${round}`)
                outcomes.add(`${actual.contains}:${actual.outcome}:${actual.edge === null}`)
            }
        }
    }
    // Every record shape of the classification must have been exercised.
    assert.deepStrictEqual([...outcomes].sort(), [
        'false:inserted:false',
        'false:inserted:true',
        'true:inserted:true',
        'true:skipped_frontier:false',
        'true:touches_free_edge:false'
    ])
})

test('scalar containment classification matches the reference for degenerate, repeated and non-finite input', () => {
    const cases = [
        {
            positions: [
                [0, 0],
                [0, 0],
                [1, 1]
            ],
            triangle: [0, 1, 2],
            point: [0.2, 0.1]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [1, 0]
            ],
            triangle: [0, 1, 2],
            point: [0.2, 0.1]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 0]
            ],
            triangle: [0, 1, 2],
            point: [0.2, 0.1]
        },
        {
            positions: [
                [0, 0],
                [1e-10, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [0, 0.5]
        },
        // Second side 1e-10 long with the point strictly inside the sliver: only the second side's length test rejects it.
        {
            positions: [
                [0, 0],
                [1, 0],
                [1, 1e-10]
            ],
            triangle: [0, 1, 2],
            point: [0.75, 2.5e-11]
        },
        // Third side 1e-10 long with the point strictly inside the sliver: only the third side's length test rejects it.
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1e-10]
            ],
            triangle: [0, 1, 2],
            point: [0.25, 2.5e-11]
        },
        // Zero-length first, second and third side with the point on the supporting line of the two remaining sides:
        // every signed distance is zero, so the sign test accepts the point and only the length test rejects the element.
        {
            positions: [
                [0, 0],
                [0, 0],
                [1, 0]
            ],
            triangle: [0, 1, 2],
            point: [0.5, 0]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [1, 0]
            ],
            triangle: [0, 1, 2],
            point: [0.5, 0]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 0]
            ],
            triangle: [0, 1, 2],
            point: [0.5, 0]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [2, 0]
            ],
            triangle: [0, 1, 2],
            point: [0.5, 0]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [Number.NaN, 0.2]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [0.2, Number.NaN]
        },
        {
            positions: [
                [0, 0],
                [Number.NaN, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [0.2, 0.2]
        },
        {
            positions: [
                [0, 0],
                [Number.POSITIVE_INFINITY, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [0.2, 0.2]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [0.5, 0.5]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [0.5, 0.5 + Number.EPSILON]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [0, 0]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [0.5, 0]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [0.5, 1e-7]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [0, 1, 2],
            point: [1 / 3, 1 / 3]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [2, 0, 1],
            point: [0, 0.4]
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangle: [0, 0, 1],
            point: [0.2, 0.2]
        }
    ]
    const constrainedSets = [new Set(), new Set(['0,1']), new Set(['0,1', '1,2', '0,2'])]
    for (const { positions, triangle, point } of cases) {
        assertMatchesReferenceForEveryVariant(positions, triangle, point, constrainedSets, JSON.stringify({ positions, triangle, point }))
    }
})

test('each side rejects the element up to the 1e-18 squared-length limit and keeps it just above', () => {
    // 1e-9 squares to the limit exactly and the next double above it squares past the limit, so the pair pins
    // both the constant and the inclusive comparison.
    const sideAtLimit = 1e-9
    const sideAboveLimit = 1.0000000000000003e-9
    assert.equal(sideAtLimit * sideAtLimit, 1e-18)
    assert.ok(sideAboveLimit > sideAtLimit && sideAboveLimit * sideAboveLimit > 1e-18)

    // Rotating the node triplet moves the short side from node 0 to node 1 into slot 0, 1 and 2 while the element
    // keeps its orientation. Node 0 is the origin, so every slot computes the same exact side vector.
    const rotations = [
        [0, 1, 2],
        [2, 0, 1],
        [1, 2, 0]
    ]
    const rejected = { contains: false, outcome: 'inserted', edge: null }
    // The point lies nearest to the long side from node 2 to node 0, within the default tolerance of a free edge.
    const kept = { contains: true, strictContains: true, outcome: 'touches_free_edge', edge: [2, 0] }
    const sides = [
        { side: 0, expected: rejected },
        { side: 1e-10, expected: rejected },
        { side: sideAtLimit, expected: rejected },
        { side: sideAboveLimit, expected: kept },
        { side: 2e-9, expected: kept }
    ]
    const constrainedSets = [new Set(), new Set(['0,1']), new Set(['0,2']), new Set(['0,1', '1,2', '0,2'])]
    for (const { side, expected } of sides) {
        const positions = [
            [0, 0],
            [side, 0],
            [0, 1]
        ]
        // Strictly inside the sliver for a positive side; on the line through the two long sides for the zero side.
        // Every signed distance is nonnegative, so the sign test never hides a missing length test.
        const point = [side / 4, 0.25]
        for (let slot = 0; slot < rotations.length; slot++) {
            const triangle = rotations[slot]
            const label = `short side ${side} in slot ${slot}`
            assertSameClassification(ReplayLinks.classifyTriangleContainment(positions, triangle, point, new Set()), expected, label)
            assertMatchesReferenceForEveryVariant(positions, triangle, point, constrainedSets, label)
        }
    }
})

test('each classification owns its record and edge pair, and inputs stay untouched', () => {
    const positions = [
        [0, 0],
        [1, 0],
        [0, 1]
    ]
    const triangle = [0, 1, 2]
    const point = [0.5, 0.01]
    const constrained = new Set(['0,1'])
    const first = ReplayLinks.classifyTriangleContainment(positions, triangle, point, constrained)
    const second = ReplayLinks.classifyTriangleContainment(positions, triangle, point, constrained)
    assert.deepStrictEqual(first, { contains: true, outcome: 'skipped_frontier', edge: [0, 1] })
    assert.notEqual(first, second)
    assert.notEqual(first.edge, second.edge)
    first.edge[0] = 9
    first.contains = false
    assert.deepStrictEqual(second, { contains: true, outcome: 'skipped_frontier', edge: [0, 1] })
    const outsideFirst = ReplayLinks.classifyTriangleContainment(positions, triangle, [5, 5], constrained)
    const outsideSecond = ReplayLinks.classifyTriangleContainment(positions, triangle, [5, 5], constrained)
    assert.notEqual(outsideFirst, outsideSecond)
    assert.deepStrictEqual(positions, [
        [0, 0],
        [1, 0],
        [0, 1]
    ])
    assert.deepStrictEqual(triangle, [0, 1, 2])
    assert.deepStrictEqual(point, [0.5, 0.01])
})

test('a missing node position fails instead of classifying', () => {
    assert.throws(
        () =>
            ReplayLinks.classifyTriangleContainment(
                [
                    [0, 0],
                    [1, 0]
                ],
                [0, 1, 2],
                [0.2, 0.2],
                new Set()
            ),
        TypeError
    )
})
