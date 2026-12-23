import assert from 'node:assert/strict'
import test from 'node:test'
import { PolygonTriangulation } from '../../../src/mesh/sampler/general/polygon-triangulation.mjs'

/**
 * Computes the signed area of a polygon.
 * @param {number[][]} points Corners.
 * @returns {number} Positive area for a counterclockwise polygon.
 */
function measure(points) {
    return points.reduce((sum, [x, y], index) => {
        const [nextX, nextY] = points[(index + 1) % points.length]
        return sum + (x * nextY - nextX * y) / 2
    }, 0)
}

/**
 * Writes a rectangle.
 * @param {number} x Left side.
 * @param {number} y Lower side.
 * @param {number} width Width.
 * @param {number} height Height.
 * @returns {number[][]} Counterclockwise corners.
 */
function rectangle(x, y, width, height) {
    return [
        [x, y],
        [x + width, y],
        [x + width, y + height],
        [x, y + height]
    ]
}

/**
 * Triangulates polygons and checks that the triangles cover the area between them exactly once.
 * @param {number[][]} outer Counterclockwise outer polygon.
 * @param {number[][][]} holes Clockwise holes.
 * @param {string} label Description of the case.
 * @returns {void}
 */
function check(outer, holes, label) {
    const points = []
    const [outerNodes, ...holeNodes] = [outer, ...holes].map((polygon) => polygon.map((point) => points.push(point) - 1))
    const triangles = new PolygonTriangulation(points).triangulate(outerNodes, holeNodes)
    const areas = triangles.map((triangle) => measure(triangle.map((node) => points[node])))
    const expected = [outer, ...holes].reduce((sum, polygon) => sum + measure(polygon), 0)
    const covered = areas.reduce((sum, area) => sum + area, 0)
    assert.equal(triangles.length, points.length + 2 * holes.length - 2, label)
    assert.ok(Math.min(...areas) >= -1e-12, `${label}: ${Math.min(...areas)}`)
    assert.ok(Math.abs(covered - expected) < 1e-9 * Math.abs(expected), `${label}: ${covered} instead of ${expected}`)
    // Every side of a polygon belongs to one triangle in its own direction.
    const sides = new Set(triangles.flatMap(([a, b, c]) => [`${a},${b}`, `${b},${c}`, `${c},${a}`]))
    for (const polygon of [outerNodes, ...holeNodes]) {
        for (const [index, node] of polygon.entries()) {
            assert.ok(sides.has(`${node},${polygon[(index + 1) % polygon.length]}`), label)
        }
    }
}

test('holes at the same height are cut out, also with rounding noise', () => {
    for (const noise of [0, 1e-16, 1e-13, 1e-9]) {
        const holes = Array.from({ length: 5 }, (unused, index) =>
            rectangle(1 + 2 * index, 1 + noise * ((index * 7) % 3), 1, 1 - noise * ((index * 5) % 3)).toReversed()
        )
        check(rectangle(0, 0, 11, 3), holes, `row with noise ${noise}`)
        const grid = holes.flatMap((hole) => [0, 2, 4].map((shift) => hole.map(([x, y]) => [x, y + shift])))
        check(rectangle(0, 0, 11, 7), grid, `grid with noise ${noise}`)
    }
})

test('polygons with several nodes on one straight side are divided', () => {
    const side = Array.from({ length: 6 }, (unused, index) => [index, 0])
    const outer = [...side, ...side.map(([x]) => [5 - x, 4])]
    check(outer, [], 'rectangle')
    check(outer, [rectangle(1, 1, 3, 2).toReversed()], 'rectangle with a hole')
})

test('a spiral and a comb are divided', () => {
    const turns = Array.from({ length: 80 }, (unused, index) => (index * Math.PI) / 10)
    const arm = (offset) => turns.map((angle) => [(1 + offset + angle / 4) * Math.cos(angle), (1 + offset + angle / 4) * Math.sin(angle)])
    check([...arm(0.6), ...arm(0).toReversed()], [], 'spiral')
    const teeth = Array.from({ length: 9 }, (unused, index) => [
        [10 - index, 5],
        [9.5 - index, 0.5]
    ]).flat()
    check([[0, 0], [10, 0], ...teeth, [0, 5]], [], 'comb')
})

test('random star polygons with holes are divided', () => {
    let seed = 1
    const random = () => {
        seed = (seed * 16807) % 2147483647
        return seed / 2147483647
    }
    const star = (x, y, size, count) =>
        Array.from({ length: count }, (unused, index) => {
            const angle = (2 * Math.PI * index) / count
            const radius = size * (0.4 + 0.6 * random())
            return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)]
        })
    for (let round = 0; round < 60; round += 1) {
        const outer = star(0, 0, 1, 24).map(([x, y]) => [10 * x, 10 * y])
        const holes = [
            [-1.5, -1.5],
            [1.5, -1.5],
            [0, 1.6]
        ].map(([x, y]) => star(x, y, 1, 3 + Math.floor(9 * random())).toReversed())
        check(outer, holes, `round ${round}`)
    }
})
