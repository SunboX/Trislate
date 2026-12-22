import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { PlanarConstraintRecovery } from '../../../src/mesh/sampler/planar/constraint-recovery.mjs'
import { ReplayTriangleGeometry } from '../../../src/mesh/sampler/bspline/polygons/replay-triangle-utils.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { IndexedEdgeCandidateQueue } from '../../../src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs'
import { MutableTriangleEdgeIndex } from '../../../src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Normalizes one mutable edge record for comparison with a rebuilt adjacency map.
 *
 * @param {{
 *     key: string,
 *     firstIndex: number,
 *     secondIndex: number,
 *     entries: {triangleIndex: number, edgeIndex: number}[],
 *     rank: number
 * }} record Mutable edge record.
 * @returns {{
 *     key: string,
 *     firstIndex: number,
 *     secondIndex: number,
 *     entries: {triangleIndex: number, edgeIndex: number}[],
 *     rank: number
 * }} Comparable record fields.
 */
function normalizeRecord(record) {
    return {
        key: record.key,
        firstIndex: record.firstIndex,
        secondIndex: record.secondIndex,
        entries: record.entries.map((entry) => ({ ...entry })),
        rank: record.rank
    }
}

/**
 * Rebuilds and normalizes the reference triangle-edge adjacency map.
 *
 * @param {number[][]} triangles Triangle index triplets.
 * @returns {{
 *     key: string,
 *     firstIndex: number,
 *     secondIndex: number,
 *     entries: {triangleIndex: number, edgeIndex: number}[],
 *     rank: number
 * }[]} Reference edge records in first-slot order.
 */
function normalizeAdjacency(triangles) {
    return [...ReplayTriangleGeometry.buildTriangleEdgeAdjacency(triangles).entries()]
        .map(([key, entries]) => {
            const [firstIndex, secondIndex] = key.split(',').map(Number)
            return {
                key,
                firstIndex,
                secondIndex,
                entries: entries.map((entry) => ({ ...entry })),
                rank: entries[0].triangleIndex * 3 + entries[0].edgeIndex
            }
        })
        .sort((firstRecord, secondRecord) => firstRecord.rank - secondRecord.rank)
}

/**
 * Asserts that a mutable index matches a fresh reference adjacency rebuild.
 *
 * @param {MutableTriangleEdgeIndex} edgeIndex Mutable edge index to inspect.
 * @returns {void}
 */
function assertMatchesFreshAdjacency(edgeIndex) {
    assert.deepEqual(edgeIndex.orderedRecords().map(normalizeRecord), normalizeAdjacency(edgeIndex.triangles))
}

/**
 * Collects every canonical edge key used by the supplied local triangles.
 *
 * @param {number[][]} triangles Triangle index triplets.
 * @returns {Set<string>} Canonical local edge keys.
 */
function collectLocalEdgeKeys(triangles) {
    const keys = new Set()
    for (const triangle of triangles) {
        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            keys.add(BoundaryConstraintEdges.edgeKey(triangle[edgeIndex], triangle[(edgeIndex + 1) % 3]))
        }
    }
    return keys
}

/**
 * Asserts that every expected local edge key appears in an affected-key set.
 *
 * @param {Set<string>} affectedKeys Actual affected edge keys.
 * @param {Set<string>} expectedKeys Expected removed or added local edge keys.
 * @returns {void}
 */
function assertContainsAffectedKeys(affectedKeys, expectedKeys) {
    for (const key of expectedKeys) {
        assert.equal(affectedKeys.has(key), true, `Expected affected edge ${key}`)
    }
}

/**
 * Computes one signed planar triangle area doubled.
 *
 * @param {number[]} first First UV point.
 * @param {number[]} second Second UV point.
 * @param {number[]} third Third UV point.
 * @returns {number} Signed doubled area.
 */
function signedPlanarTriangleArea(first, second, third) {
    return (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0])
}

/**
 * Reports whether one point lies on one segment using the replay predicate tolerance.
 *
 * @param {number[]} point Candidate UV point.
 * @param {number[]} first Segment start UV.
 * @param {number[]} second Segment end UV.
 * @returns {boolean} `true` when the point lies on the segment.
 */
function pointOnSegment(point, first, second) {
    const cross = (point[0] - first[0]) * (second[1] - first[1]) - (point[1] - first[1]) * (second[0] - first[0])
    if (Math.abs(cross) > 1e-8) {
        return false
    }

    return (point[0] - first[0]) * (point[0] - second[0]) + (point[1] - first[1]) * (point[1] - second[1]) <= 1e-8
}

/**
 * Reports whether two segments cross strictly away from their endpoints.
 *
 * @param {number[]} firstStart First segment start.
 * @param {number[]} firstEnd First segment end.
 * @param {number[]} secondStart Second segment start.
 * @param {number[]} secondEnd Second segment end.
 * @returns {boolean} `true` when the segment interiors cross.
 */
function segmentsProperlyIntersect2D(firstStart, firstEnd, secondStart, secondEnd) {
    if (
        pointOnSegment(firstStart, secondStart, secondEnd) ||
        pointOnSegment(firstEnd, secondStart, secondEnd) ||
        pointOnSegment(secondStart, firstStart, firstEnd) ||
        pointOnSegment(secondEnd, firstStart, firstEnd)
    ) {
        return false
    }

    return (
        signedPlanarTriangleArea(firstStart, firstEnd, secondStart) * signedPlanarTriangleArea(firstStart, firstEnd, secondEnd) < -1e-12 &&
        signedPlanarTriangleArea(secondStart, secondEnd, firstStart) * signedPlanarTriangleArea(secondStart, secondEnd, firstEnd) < -1e-12
    )
}

/**
 * Rebuilds baseline adjacency and collects proper crossings in first-slot rank order.
 *
 * @param {number[][]} positions Planar UV positions.
 * @param {number[][]} triangles Triangle index triplets.
 * @param {number} firstIndex Target segment start index.
 * @param {number} secondIndex Target segment end index.
 * @returns {string[]} Canonical crossing edge keys.
 */
function collectReferenceCrossingEdgeKeys(positions, triangles, firstIndex, secondIndex) {
    const keys = []
    for (const candidateKey of ReplayTriangleGeometry.buildTriangleEdgeAdjacency(triangles).keys()) {
        const [candidateFirstIndex, candidateSecondIndex] = candidateKey.split(',').map(Number)
        if (
            positions[candidateFirstIndex] &&
            positions[candidateSecondIndex] &&
            segmentsProperlyIntersect2D(
                positions[firstIndex],
                positions[secondIndex],
                positions[candidateFirstIndex],
                positions[candidateSecondIndex]
            )
        ) {
            keys.push(candidateKey)
        }
    }
    return keys
}

/**
 * Recovers one segment with a full adjacency rebuild before every flip.
 *
 * The first crossing edge in first-slot rank order whose two triangles form a convex quadrilateral is flipped
 * until the segment is an edge. This is the rescan that the incremental candidate queue has to reproduce.
 *
 * @param {number[][]} positions Planar UV positions.
 * @param {number[][]} triangles Initial triangle index triplets, not mutated.
 * @param {number} firstIndex Target segment start index.
 * @param {number} secondIndex Target segment end index.
 * @returns {{triangles: number[][], flippedKeys: string[], recovered: boolean}} Final triangles and the flipped edges in order.
 */
function recoverEdgeByRescan(positions, triangles, firstIndex, secondIndex) {
    const current = triangles.map((triangle) => triangle.slice())
    const flippedKeys = []
    const targetKey = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
    for (let iteration = 0; iteration < triangles.length * 4; iteration += 1) {
        const adjacency = ReplayTriangleGeometry.buildTriangleEdgeAdjacency(current)
        if (adjacency.has(targetKey)) {
            return { triangles: current, flippedKeys, recovered: true }
        }
        const key = collectReferenceCrossingEdgeKeys(positions, current, firstIndex, secondIndex).find((candidateKey) => {
            const entries = adjacency.get(candidateKey)
            const [start, end] = candidateKey.split(',').map(Number)
            const opposites = entries.map((entry) => current[entry.triangleIndex].find((index) => index !== start && index !== end))
            return entries.length === 2 && segmentsProperlyIntersect2D(...[start, end, ...opposites].map((index) => positions[index]))
        })
        if (!key) {
            break
        }
        const [start, end] = key.split(',').map(Number)
        const [firstTriangle, secondTriangle] = adjacency.get(key).map((entry) => entry.triangleIndex)
        const firstOpposite = current[firstTriangle].find((index) => index !== start && index !== end)
        const secondOpposite = current[secondTriangle].find((index) => index !== start && index !== end)
        current[firstTriangle] = [firstOpposite, start, secondOpposite]
        current[secondTriangle] = [firstOpposite, secondOpposite, end]
        flippedKeys.push(key)
    }
    return { triangles: current, flippedKeys, recovered: false }
}

/**
 * Creates one triangulated strip whose end vertices see each other across every interior edge.
 *
 * @param {number} columnCount Number of vertex pairs between the two end vertices.
 * @param {function(): number} random Deterministic number generator.
 * @returns {{positions: number[][], triangles: number[][], target: number[]}} Strip with its crossed constraint.
 */
function createCrossedStrip(columnCount, random) {
    const positions = [[0, 0]]
    for (let column = 1; column <= columnCount; column += 1) {
        positions.push([column, -0.2 - random()], [column + random() * 0.3, 0.2 + random()])
    }
    positions.push([columnCount + 1, 0])
    const endIndex = positions.length - 1
    const triangles = [[0, 1, 2]]
    for (let column = 1; column < columnCount; column += 1) {
        const lower = column * 2 - 1
        const corners = [lower, lower + 2, lower + 3, lower + 1]
        if (random() < 0.5) {
            triangles.push([corners[0], corners[1], corners[2]], [corners[0], corners[2], corners[3]])
        } else {
            triangles.push([corners[0], corners[1], corners[3]], [corners[1], corners[2], corners[3]])
        }
    }
    triangles.push([endIndex - 2, endIndex, endIndex - 1])
    for (let index = triangles.length - 1; index > 0; index -= 1) {
        const other = Math.floor(random() * (index + 1))
        const held = triangles[index]
        triangles[index] = triangles[other]
        triangles[other] = held
    }
    return { positions, triangles, target: [0, endIndex] }
}

/**
 * Replaces triangles and resolves the affected edge identities to their canonical keys.
 *
 * @param {MutableTriangleEdgeIndex} edgeIndex Mutable edge index to update.
 * @param {{triangleIndex: number, triangle: number[]}[]} replacements Indexed triangle replacements.
 * @returns {Set<string>} Removed or added local edge keys.
 */
function replaceAndCollectKeys(edgeIndex, replacements) {
    const keysById = new Map(edgeIndex.orderedRecords().map((record) => [record.edgeId, record.key]))
    const { affectedEdgeIds } = edgeIndex.replaceTrianglesIndexed(replacements)
    for (const record of edgeIndex.orderedRecords()) {
        keysById.set(record.edgeId, record.key)
    }
    return new Set(affectedEdgeIds.map((edgeId) => keysById.get(edgeId)))
}

/**
 * Creates one deterministic pseudo-random number generator.
 *
 * @param {number} seed Initial unsigned 32-bit state.
 * @returns {function(): number} Next value in `[0, 1)`.
 */
function createDeterministicRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 0x100000000
    }
}

/**
 * Collects stable incident descriptors by global triangle-slot rank.
 *
 * @param {MutableTriangleEdgeIndex} edgeIndex Mutable edge index.
 * @returns {Map<number, object>} Stable descriptor by slot rank.
 */
function collectSlotDescriptors(edgeIndex) {
    const descriptors = new Map()
    for (const record of edgeIndex.orderedRecords()) {
        for (const entry of record.entries) {
            descriptors.set(entry.triangleIndex * 3 + entry.edgeIndex, entry)
        }
    }
    return descriptors
}

test('constructs deterministic edge records equivalent to a fresh adjacency rebuild', () => {
    const triangles = [
        [0, 1, 2],
        [2, 1, 3],
        [2, 3, 4]
    ]

    const edgeIndex = new MutableTriangleEdgeIndex(triangles)

    assert.strictEqual(edgeIndex.triangles, triangles)
    assert.deepEqual(edgeIndex.orderedRecords().map(normalizeRecord), normalizeAdjacency(triangles))
    assert.equal(edgeIndex.has(BoundaryConstraintEdges.edgeKey(1, 2)), true)
    assert.deepEqual(edgeIndex.get(BoundaryConstraintEdges.edgeKey(1, 2)).entries, [
        { triangleIndex: 0, edgeIndex: 1 },
        { triangleIndex: 1, edgeIndex: 0 }
    ])
})

test('incrementally replaces adjacent triangles with stable ranks and record versions', () => {
    const initialTriangles = [
        [0, 1, 2],
        [0, 2, 3]
    ]
    const flippedTriangles = [
        [0, 1, 3],
        [1, 2, 3]
    ]
    const ownedTriangles = initialTriangles.map((triangle) => triangle.slice())
    const edgeIndex = new MutableTriangleEdgeIndex(ownedTriangles)
    const stableFirstVersion = edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 1)).version
    const stableSecondVersion = edgeIndex.get(BoundaryConstraintEdges.edgeKey(2, 3)).version
    const changingFirstVersion = edgeIndex.get(BoundaryConstraintEdges.edgeKey(1, 2)).version
    const changingSecondVersion = edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 3)).version
    const originalDiagonalVersion = edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 2)).version

    const firstAffectedKeys = replaceAndCollectKeys(edgeIndex, [
        { triangleIndex: 0, triangle: flippedTriangles[0] },
        { triangleIndex: 1, triangle: flippedTriangles[1] }
    ])

    assertMatchesFreshAdjacency(edgeIndex)
    assertContainsAffectedKeys(firstAffectedKeys, collectLocalEdgeKeys([...initialTriangles, ...flippedTriangles]))
    assert.strictEqual(edgeIndex.triangles, ownedTriangles)
    assert.deepEqual(edgeIndex.triangles, flippedTriangles)
    assert.equal(edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 1)).version, stableFirstVersion)
    assert.equal(edgeIndex.get(BoundaryConstraintEdges.edgeKey(2, 3)).version, stableSecondVersion)
    assert.ok(edgeIndex.get(BoundaryConstraintEdges.edgeKey(1, 2)).version > changingFirstVersion)
    assert.ok(edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 3)).version > changingSecondVersion)
    assert.equal(edgeIndex.has(BoundaryConstraintEdges.edgeKey(0, 2)), false)
    assert.ok(edgeIndex.get(BoundaryConstraintEdges.edgeKey(1, 3)).version > originalDiagonalVersion)

    const firstFlipChangingFirstVersion = edgeIndex.get(BoundaryConstraintEdges.edgeKey(1, 2)).version
    const firstFlipChangingSecondVersion = edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 3)).version
    const flippedDiagonalVersion = edgeIndex.get(BoundaryConstraintEdges.edgeKey(1, 3)).version
    const secondAffectedKeys = replaceAndCollectKeys(edgeIndex, [
        { triangleIndex: 0, triangle: initialTriangles[0] },
        { triangleIndex: 1, triangle: initialTriangles[1] }
    ])

    assertMatchesFreshAdjacency(edgeIndex)
    assertContainsAffectedKeys(secondAffectedKeys, collectLocalEdgeKeys([...flippedTriangles, ...initialTriangles]))
    assert.strictEqual(edgeIndex.triangles, ownedTriangles)
    assert.deepEqual(edgeIndex.triangles, initialTriangles)
    assert.equal(edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 1)).version, stableFirstVersion)
    assert.equal(edgeIndex.get(BoundaryConstraintEdges.edgeKey(2, 3)).version, stableSecondVersion)
    assert.ok(edgeIndex.get(BoundaryConstraintEdges.edgeKey(1, 2)).version > firstFlipChangingFirstVersion)
    assert.ok(edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 3)).version > firstFlipChangingSecondVersion)
    assert.equal(edgeIndex.has(BoundaryConstraintEdges.edgeKey(1, 3)), false)
    assert.ok(edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 2)).version > originalDiagonalVersion)
    assert.ok(edgeIndex.get(BoundaryConstraintEdges.edgeKey(0, 2)).version > flippedDiagonalVersion)
})

test('returns numeric live and retired edge changes of one diagonal flip', () => {
    const initialTriangles = [
        [0, 1, 2],
        [0, 2, 3]
    ]
    const replacements = [
        { triangleIndex: 0, triangle: [0, 1, 3] },
        { triangleIndex: 1, triangle: [1, 2, 3] }
    ]
    const indexed = new MutableTriangleEdgeIndex(initialTriangles.map((triangle) => triangle.slice()))
    const stableKey = BoundaryConstraintEdges.edgeKey(0, 1)
    const removedDiagonalKey = BoundaryConstraintEdges.edgeKey(0, 2)
    const stableRecord = indexed.get(stableKey)
    const stableEntry = stableRecord.entries[0]
    const stableEdgeId = indexed.edgeIdForKey(stableKey)
    const removedDiagonalId = indexed.edgeIdForKey(removedDiagonalKey)

    const changeSet = indexed.replaceTrianglesIndexed(replacements)

    const changedTriangles = [...initialTriangles, ...replacements.map((replacement) => replacement.triangle)]
    assert.deepEqual(
        new Set(changeSet.affectedEdgeIds),
        new Set([...collectLocalEdgeKeys(changedTriangles)].map((key) => indexed.edgeIdForKey(key)))
    )
    assert.deepEqual(
        changeSet.liveRecords.map((record) => record.edgeId),
        changeSet.affectedEdgeIds.filter((edgeId) => indexed.getById(edgeId)).map((edgeId) => indexed.getById(edgeId).edgeId)
    )
    assert.deepEqual(changeSet.retiredEdgeIds, [removedDiagonalId])
    assert.strictEqual(indexed.getById(stableEdgeId), stableRecord)
    assert.strictEqual(indexed.get(stableKey).entries[0], stableEntry)
    assert.equal(indexed.get(stableKey).version, stableRecord.version)
    assertMatchesFreshAdjacency(indexed)
})

test('resolves retired and newly registered edge IDs when key lookup starts after a flip', () => {
    const index = new MutableTriangleEdgeIndex([
        [0, 1, 2],
        [0, 2, 3],
        [4, 5, 6],
        [4, 6, 7]
    ])
    const firstFlip = index.replaceTrianglePairIndexedReusable(0, [0, 1, 3], 1, [1, 2, 3])
    const [retiredId] = firstFlip.retiredEdgeIds
    assert.equal(index.edgeIdForKey('0,2'), retiredId)
    assert.equal(index.get('0,2'), undefined)
    assert.equal(index.get('1,3').key, '1,3')
    assert.equal(index.edgeIdForKey('5,7'), undefined)

    index.replaceTrianglePairIndexedReusable(2, [4, 5, 7], 3, [5, 6, 7])
    assert.equal(index.edgeIdForKey('5,7'), index.get('5,7').edgeId)
    assert.equal(index.getById(index.edgeIdForKey('5,7')).key, '5,7')
    index.replaceTrianglePairIndexedReusable(0, [0, 1, 2], 1, [0, 2, 3])
    assert.equal(index.get('0,2').edgeId, retiredId)
})

test('keeps numeric replacement state aligned with a fresh index through deterministic repeated flips', () => {
    const initialTriangles = [
        [0, 1, 2],
        [0, 2, 3],
        [4, 5, 6],
        [4, 6, 7]
    ]
    const states = [
        {
            initial: [
                [0, 1, 2],
                [0, 2, 3]
            ],
            flipped: [
                [0, 1, 3],
                [1, 2, 3]
            ]
        },
        {
            initial: [
                [4, 5, 6],
                [4, 6, 7]
            ],
            flipped: [
                [4, 5, 7],
                [5, 6, 7]
            ]
        }
    ]
    const indexed = new MutableTriangleEdgeIndex(initialTriangles.map((triangle) => triangle.slice()))
    const stableDescriptors = collectSlotDescriptors(indexed)
    const knownEdgeIds = new Map(indexed.orderedRecords().map((record) => [record.key, record.edgeId]))
    const flippedStates = [false, false]
    const random = createDeterministicRandom(0x5eed1234)

    for (let iteration = 0; iteration < 100; iteration += 1) {
        const stateIndex = Math.floor(random() * states.length)
        flippedStates[stateIndex] = !flippedStates[stateIndex]
        const triangleIndex = stateIndex * 2
        const triangles = flippedStates[stateIndex] ? states[stateIndex].flipped : states[stateIndex].initial
        const replacements = triangles.map((triangle, offset) => ({ triangleIndex: triangleIndex + offset, triangle }))
        const previousTriangles = indexed.triangles.slice(triangleIndex, triangleIndex + 2)
        const expectedTriangles = indexed.triangles.slice()
        expectedTriangles.splice(triangleIndex, 2, ...triangles)
        const changeSet = indexed.replaceTrianglesIndexed(replacements)

        assert.deepEqual(
            new Set(changeSet.affectedEdgeIds),
            new Set([...collectLocalEdgeKeys([...previousTriangles, ...triangles])].map((key) => indexed.edgeIdForKey(key)))
        )
        assertMatchesFreshAdjacency(indexed)
        assert.deepEqual(indexed.triangles, expectedTriangles)
        for (const record of indexed.orderedRecords()) {
            const knownEdgeId = knownEdgeIds.get(record.key)
            if (knownEdgeId === undefined) {
                knownEdgeIds.set(record.key, record.edgeId)
            } else {
                assert.equal(record.edgeId, knownEdgeId)
            }
            for (const entry of record.entries) {
                assert.strictEqual(entry, stableDescriptors.get(entry.triangleIndex * 3 + entry.edgeIndex))
            }
        }
    }
})

test('keeps the reusable paired-flip path aligned with indexed replacement snapshots', () => {
    const initialTriangles = [
        [0, 1, 2],
        [0, 2, 3],
        [4, 5, 6],
        [4, 6, 7]
    ]
    const states = [
        {
            initial: [
                [0, 1, 2],
                [0, 2, 3]
            ],
            flipped: [
                [0, 1, 3],
                [1, 2, 3]
            ]
        },
        {
            initial: [
                [4, 5, 6],
                [4, 6, 7]
            ],
            flipped: [
                [4, 5, 7],
                [5, 6, 7]
            ]
        }
    ]
    const reusable = new MutableTriangleEdgeIndex(initialTriangles.map((triangle) => triangle.slice()))
    const snapshots = new MutableTriangleEdgeIndex(initialTriangles.map((triangle) => triangle.slice()))
    const flippedStates = [false, false]
    const random = createDeterministicRandom(0x51a7c0de)
    let previousReusableChangeSet = null

    for (let iteration = 0; iteration < 1000; iteration += 1) {
        const stateIndex = Math.floor(random() * states.length)
        flippedStates[stateIndex] = !flippedStates[stateIndex]
        const triangleIndex = stateIndex * 2
        const triangles = flippedStates[stateIndex] ? states[stateIndex].flipped : states[stateIndex].initial
        const reusableChangeSet = reusable.replaceTrianglePairIndexedReusable(
            triangleIndex,
            triangles[0].slice(),
            triangleIndex + 1,
            triangles[1].slice()
        )
        const snapshotChangeSet = snapshots.replaceTrianglesIndexed([
            { triangleIndex, triangle: triangles[0] },
            { triangleIndex: triangleIndex + 1, triangle: triangles[1] }
        ])

        if (previousReusableChangeSet) {
            assert.strictEqual(reusableChangeSet, previousReusableChangeSet)
        }
        previousReusableChangeSet = reusableChangeSet
        assert.deepEqual(reusableChangeSet.affectedEdgeIds, snapshotChangeSet.affectedEdgeIds)
        assert.deepEqual(
            reusableChangeSet.liveRecords.map((record) => [record.edgeId, record.rank, record.version]),
            snapshotChangeSet.liveRecords.map((record) => [record.edgeId, record.rank, record.version])
        )
        assert.deepEqual(reusableChangeSet.retiredEdgeIds, snapshotChangeSet.retiredEdgeIds)
        assert.deepEqual(reusable.orderedRecords().map(normalizeRecord), snapshots.orderedRecords().map(normalizeRecord))
        assert.deepEqual(reusable.triangles, snapshots.triangles)
        assertMatchesFreshAdjacency(reusable)
    }
})

test('falls back to generic reusable replacement when paired triangle indexes overlap', () => {
    const reusable = new MutableTriangleEdgeIndex([
        [0, 1, 2],
        [0, 2, 3]
    ])
    const reference = new MutableTriangleEdgeIndex([
        [0, 1, 2],
        [0, 2, 3]
    ])
    const firstReplacement = [0, 1, 3]
    const secondReplacement = [1, 2, 3]

    const actual = reusable.replaceTrianglePairIndexedReusable(0, firstReplacement.slice(), 0, secondReplacement.slice())
    const expected = reference.replaceTrianglesIndexed([
        { triangleIndex: 0, triangle: firstReplacement },
        { triangleIndex: 0, triangle: secondReplacement }
    ])

    assert.deepEqual(actual.affectedEdgeIds, expected.affectedEdgeIds)
    assert.deepEqual(
        actual.liveRecords.map((record) => [record.edgeId, record.rank, record.version]),
        expected.liveRecords.map((record) => [record.edgeId, record.rank, record.version])
    )
    assert.deepEqual(actual.retiredEdgeIds, expected.retiredEdgeIds)
    assert.deepEqual(reusable.orderedRecords().map(normalizeRecord), reference.orderedRecords().map(normalizeRecord))
    assert.deepEqual(reusable.triangles, reference.triangles)
})

test('uses fixed-size old and new slot storage for paired replacement', async () => {
    const source = await readFile(path.join(repoRoot, 'src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs'), 'utf8')
    const startIndex = source.indexOf('replaceTrianglePairIndexedReusable(')
    const endIndex = source.indexOf('/**\n     * Applies one triangle replacement', startIndex)

    assert.ok(startIndex >= 0 && endIndex > startIndex, 'Expected the reusable paired replacement implementation')
    const pairedSource = source.slice(startIndex, endIndex)
    assert.match(pairedSource, /#reusableOldPairEdgeIds/)
    assert.match(pairedSource, /#reusableNewPairEdgeIds/)
    assert.match(pairedSource, /#preparePairedEdgeIds\s*\(/)
    assert.match(pairedSource, /#finalizePairedReplacement\s*\(/)
})

test('reuses one incident-slot descriptor across local triangle updates', () => {
    const edgeIndex = new MutableTriangleEdgeIndex([
        [0, 1, 2],
        [0, 2, 3]
    ])
    const stableKey = BoundaryConstraintEdges.edgeKey(0, 1)
    const initialEntry = edgeIndex.get(stableKey).entries[0]

    edgeIndex.replaceTrianglesIndexed([
        { triangleIndex: 0, triangle: [0, 1, 3] },
        { triangleIndex: 1, triangle: [1, 2, 3] }
    ])

    const refreshedEntry = edgeIndex.get(stableKey).entries[0]
    assert.deepEqual(refreshedEntry, { triangleIndex: 0, edgeIndex: 0 })
    assert.strictEqual(refreshedEntry, initialEntry)
})

test('flips constraint crossings in the same rank order as baseline adjacency rescans', () => {
    const cases = [
        {
            positions: [
                [0, 0],
                [2, 0],
                [2, 2],
                [0, 2]
            ],
            triangles: [
                [0, 1, 2],
                [0, 2, 3]
            ],
            target: [1, 3]
        },
        {
            positions: [
                [0, 0],
                [2, 0],
                [2, 2],
                [0, 2],
                [1, 1.2]
            ],
            triangles: [
                [0, 1, 4],
                [1, 2, 4],
                [2, 3, 4],
                [3, 0, 4]
            ],
            target: [0, 2]
        }
    ]
    const random = createDeterministicRandom(0x7a11ed)
    for (let columnCount = 2; columnCount <= 9; columnCount += 1) {
        for (let variation = 0; variation < 12; variation += 1) {
            cases.push(createCrossedStrip(columnCount, random))
        }
    }

    let multipleFlipCount = 0
    for (const { positions, triangles, target } of cases) {
        const reference = recoverEdgeByRescan(positions, triangles, target[0], target[1])
        if (!reference.recovered) {
            // Alternating flips exhaust the iteration budget; the cavity fallback then replaces the flip result.
            continue
        }
        multipleFlipCount += reference.flippedKeys.length > 1 ? 1 : 0
        assert.deepEqual(PlanarConstraintRecovery.enforceLoopEdges(positions, triangles, [target], [0]), reference.triangles)
    }
    assert.ok(multipleFlipCount > 50, 'Expected mostly constraints that cross several edges')
})

test('reports an affected edge whose rank and version survive a local opposite vertex change', () => {
    const triangles = [
        [0, 1, 2],
        [0, 2, 3]
    ]
    const edgeIndex = new MutableTriangleEdgeIndex(triangles.map((triangle) => triangle.slice()))
    const candidateQueue = new IndexedEdgeCandidateQueue()
    const stableKey = BoundaryConstraintEdges.edgeKey(0, 1)
    const initialRecord = edgeIndex.get(stableKey)
    const initialRank = initialRecord.rank
    const initialVersion = initialRecord.version

    candidateQueue.upsert(initialRecord)
    candidateQueue.upsert(initialRecord)
    assert.equal(candidateQueue.size, 1)
    assert.strictEqual(candidateQueue.shift(edgeIndex), initialRecord)

    const changeSet = edgeIndex.replaceTrianglesIndexed([
        { triangleIndex: 0, triangle: [0, 1, 3] },
        { triangleIndex: 1, triangle: [1, 2, 3] }
    ])
    const refreshedRecord = edgeIndex.get(stableKey)

    assert.equal(changeSet.affectedEdgeIds.includes(edgeIndex.edgeIdForKey(stableKey)), true)
    assert.equal(changeSet.liveRecords.includes(refreshedRecord), true)
    assert.equal(refreshedRecord.rank, initialRank)
    assert.equal(refreshedRecord.version, initialVersion)
    assert.deepEqual(edgeIndex.triangles[0], [0, 1, 3])

    candidateQueue.upsert(refreshedRecord)
    candidateQueue.upsert(refreshedRecord)
    assert.equal(candidateQueue.size, 1)
    assert.strictEqual(candidateQueue.shift(edgeIndex), refreshedRecord)
    assert.equal(candidateQueue.size, 0)
})
