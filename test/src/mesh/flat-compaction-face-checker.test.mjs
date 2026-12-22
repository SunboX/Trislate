import assert from 'node:assert/strict'
import test from 'node:test'
import { DelaunayTriangles } from '../../../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'
import { MeshFaceChecker } from '../../../src/mesh/sampler/triangulation/mesh-face-checker.mjs'
import { ReplayFrontierCuts } from '../../../src/mesh/sampler/bspline/polygons/replay-polygon-frontier-cuts.mjs'
import { ReplayPolygonPredicates } from '../../../src/mesh/sampler/bspline/polygons/simple-polygon-predicates.mjs'

/**
 * Deterministic 32-bit linear congruential generator.
 * @param {number} seed Initial state.
 * @returns {function(): number} Next value in [0, 1) per call.
 */
function generator(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 2 ** 32
    }
}

test('flat compaction keeps the nodes, order, remap and copies of triplet compaction', () => {
    const random = generator(5)
    for (let round = 0; round < 40; round += 1) {
        const positions = Array.from({ length: 30 }, () => [random(), random()])
        const triangles = Array.from({ length: Math.floor(random() * 25) }, () =>
            [0, 1, 2].map(() => Math.floor(random() * positions.length))
        )
        const nestedRemap = {}
        const flatRemap = {}
        const nested = DelaunayTriangles.compactPositions(positions, triangles, nestedRemap)
        const flat = DelaunayTriangles.compactFlatPositions(positions, triangles.flat(), flatRemap)
        assert.deepEqual(flat, nested)
        assert.deepEqual(flatRemap, nestedRemap)
        for (const uv of flat.positions) {
            assert.equal(positions.includes(uv), false)
        }
    }
})

/**
 * Tests every pair of boundary segments in nested-loop order without bounding-box pruning.
 * @param {{edgeId: number, points: number[][]}[][]} wires Per-wire pcurve chains.
 * @param {number} faceDeflection Face deflection.
 * @returns {number[]} Selected edge IDs in insertion order.
 */
function referenceIntersectingEdges(wires, faceDeflection) {
    const segments = wires.map((wire) =>
        wire.flatMap(({ edgeId, points }) => points.slice(1).map((last, index) => ({ edgeId, first: points[index], last })))
    )
    const result = new Set()
    const tolerance = 2 * faceDeflection
    const maximumLoopArea = Math.PI * tolerance * tolerance
    for (let wire = 0; wire < segments.length; wire += 1) {
        for (let otherWire = wire; otherWire < segments.length; otherWire += 1) {
            for (let firstIndex = 0; firstIndex < segments[wire].length; firstIndex += 1) {
                const first = segments[wire][firstIndex]
                const start = wire === otherWire && maximumLoopArea > 0 ? firstIndex + 1 : 0
                for (let lastIndex = start; lastIndex < segments[otherWire].length; lastIndex += 1) {
                    const last = segments[otherWire][lastIndex]
                    const box = (segment) => [
                        Math.min(segment.first[0], segment.last[0]) - 1e-7,
                        Math.max(segment.first[0], segment.last[0]) + 1e-7,
                        Math.min(segment.first[1], segment.last[1]) - 1e-7,
                        Math.max(segment.first[1], segment.last[1]) + 1e-7
                    ]
                    const [aMinU, aMaxU, aMinV, aMaxV] = box(first)
                    const [bMinU, bMaxU, bMinV, bMaxV] = box(last)
                    if (aMaxU < bMinU || bMaxU < aMinU || aMaxV < bMinV || bMaxV < aMinV) {
                        continue
                    }
                    const shared = [first.first, first.last].some((a) =>
                        [last.first, last.last].some(
                            (b) => a[0] === b[0] && a[1] === b[1] && Number.isFinite(a[0]) && Number.isFinite(a[1])
                        )
                    )
                    if (shared) {
                        continue
                    }
                    const intersection = ReplayFrontierCuts.describeFrontierIntersection(
                        first.first,
                        first.last,
                        last.first,
                        last.last
                    )
                    if (intersection?.kind !== 'cross') {
                        continue
                    }
                    const angle = ReplayPolygonPredicates.signedAngle(
                        [first.last[0] - first.first[0], first.last[1] - first.first[1]],
                        [last.last[0] - last.first[0], last.last[1] - last.first[1]]
                    )
                    if (Math.abs(angle) < (5 * Math.PI) / 180) {
                        continue
                    }
                    if (wire === otherWire) {
                        let previous = [0, 0]
                        let doubleArea = 0
                        for (let index = firstIndex; index < lastIndex; index += 1) {
                            const point = segments[wire][index].last
                            const current = [point[0] - intersection.point[0], point[1] - intersection.point[1]]
                            if (current[0] * current[0] + current[1] * current[1] < 2 ** -1022) {
                                continue
                            }
                            if (previous[0] * previous[0] + previous[1] * previous[1] > 2 ** -1022) {
                                doubleArea += previous[0] * current[1] - previous[1] * current[0]
                            }
                            previous = current
                        }
                        if (Math.abs(doubleArea / 2) < maximumLoopArea) {
                            continue
                        }
                    }
                    result.add(first.edgeId)
                    result.add(last.edgeId)
                }
            }
        }
    }
    return [...result]
}

test('face checker crossings match the unpruned nested selection on random self-crossing wires', () => {
    const random = generator(17)
    let selected = 0
    for (let round = 0; round < 80; round += 1) {
        let edgeId = 1
        const wires = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
            Array.from({ length: 1 + Math.floor(random() * 4) }, () => ({
                edgeId: edgeId++,
                points: Array.from({ length: 2 + Math.floor(random() * 6) }, () => [
                    Math.round(random() * 40) / 8,
                    Math.round(random() * 40) / 8
                ])
            }))
        )
        const deflection = [0, 0.01, 0.2, 1, NaN][round % 5]
        const expected = referenceIntersectingEdges(wires, deflection)
        selected += expected.length
        assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, deflection)], expected, String(round))
    }
    assert.ok(selected > 0)
})
