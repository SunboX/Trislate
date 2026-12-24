import assert from 'node:assert/strict'
import test from 'node:test'
import { RegionMesh } from '../../../src/mesh/sampler/general/face-mesher.mjs'
import { NodePairs, PolygonTriangulation } from '../../../src/mesh/sampler/general/polygon-triangulation.mjs'
import { SurfaceChart } from '../../../src/mesh/sampler/general/surface-chart.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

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
 * Writes a regular polygon.
 * @param {number} x First coordinate of the center.
 * @param {number} y Second coordinate of the center.
 * @param {number} radius Distance of the corners from the center.
 * @param {number} count Number of corners.
 * @returns {number[][]} Counterclockwise corners.
 */
function round(x, y, radius, count) {
    return Array.from({ length: count }, (_, index) => {
        const angle = (2 * Math.PI * index) / count
        return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)]
    })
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
    /**
     * Builds one side of the spiral.
     * @param {number} offset Distance from the inner side.
     * @returns {number[][]} Points from the center outwards.
     */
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
    /**
     * Returns the next number of a repeatable sequence.
     * @returns {number} Number between 0 and 1.
     */
    const random = () => {
        seed = (seed * 16807) % 2147483647
        return seed / 2147483647
    }
    /**
     * Builds a polygon whose corners have random distances from its center.
     * @param {number} x Center along U.
     * @param {number} y Center along V.
     * @param {number} size Largest distance of a corner.
     * @param {number} count Number of corners.
     * @returns {number[][]} Counterclockwise corners.
     */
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

test('wires with thousands of corners are divided', () => {
    const random = createRandom(3)
    const count = 4000
    const outer = Array.from({ length: count }, (_, index) => {
        const angle = (2 * Math.PI * index) / count
        const radius = 10 + 2 * Math.sin(9 * angle) + 0.02 * random()
        return [radius * Math.cos(angle), radius * Math.sin(angle)]
    })
    const holes = [-3, 0, 3].flatMap((x) => [-3, 0, 3].map((y) => round(x, y, 1.2, 300).toReversed()))
    check(outer, holes, 'wave with nine holes')
})

test('a long strip is divided into triangles of even shape', () => {
    const length = 500
    const lower = Array.from({ length }, (_, index) => [index, 0])
    const upper = Array.from({ length }, (_, index) => [index + 0.4, 1]).toReversed()
    const points = [...lower, ...upper]
    const triangles = new PolygonTriangulation(points).triangulate([...points.keys()], [])
    assert.equal(triangles.length, points.length - 2)
    for (const triangle of triangles) {
        const sides = triangle.map((node, corner) => {
            const [from, to] = [points[node], points[triangle[(corner + 1) % 3]]]
            return Math.hypot(to[0] - from[0], to[1] - from[1])
        })
        assert.ok(Math.max(...sides) < 2.5, `Triangle ${triangle} with the sides ${sides}`)
    }
})

test('chains of holes that meet at their corners are cut out together', () => {
    const random = createRandom(9)
    for (const [chains, length] of [
        [1, 2],
        [2, 7],
        [5, 40]
    ]) {
        // Each hole of a chain starts at the last corner of the previous one. The file can list them in any order.
        const holes = Array.from({ length: chains * length }, (_, index) => [Math.floor(index / length), index % length])
            .map(([chain, index]) => ({ hole: rectangle(index + 3 * chain, index, 1, 1).toReversed(), place: random() }))
            .toSorted((first, second) => first.place - second.place)
            .map(({ hole }) => hole)
        const plate = rectangle(-1, -1, length + 3 * chains, length + 2)
        const points = []
        const [outer, ...inner] = [plate, ...holes].map((polygon) => polygon.map((point) => points.push(point) - 1))
        const triangles = new PolygonTriangulation(points).triangulate(outer, inner)
        const areas = triangles.map((triangle) => measure(triangle.map((node) => points[node])))
        assert.ok(Math.min(...areas) >= 0, `${chains} chains of ${length}: ${Math.min(...areas)}`)
        const covered = areas.reduce((sum, area) => sum + area, 0)
        assert.ok(Math.abs(covered - (measure(plate) - holes.length)) < 1e-6, `${chains} chains of ${length}: ${covered}`)
        // A chain needs one bridge to the outline and none between its holes.
        assert.equal(triangles.length, points.length + 2 * chains - 2)
    }
})

/**
 * Triangulates polygons that can visit a node several times.
 * @param {number[][]} points Points of all nodes.
 * @param {number[]} outer Nodes of the outer polygon.
 * @param {number[][]} holes Nodes of the holes.
 * @returns {{area: number, smallest: number, sides: Set<string>}} Sum of the signed triangle areas, the smallest one of them, and the
 *     directed sides of all triangles.
 */
function cover(points, outer, holes) {
    const triangles = new PolygonTriangulation(points).triangulate(outer, holes)
    const areas = triangles.map((triangle) => measure(triangle.map((node) => points[node])))
    return {
        area: areas.reduce((sum, area) => sum + area, 0),
        smallest: Math.min(...areas),
        sides: new Set(triangles.flatMap(([a, b, c]) => [`${a},${b}`, `${b},${c}`, `${c},${a}`]))
    }
}

test('areas that touch at a corner are divided one by one, each with its own holes', () => {
    const points = [...rectangle(0, 0, 4, 4), ...rectangle(4, 4, 2, 2).slice(1), ...rectangle(1, 1, 1, 1), ...rectangle(4.5, 4.5, 1, 1)]
    const outer = [0, 1, 2, 4, 5, 6, 2, 3]
    const holes = [
        [7, 10, 9, 8],
        [11, 14, 13, 12]
    ]
    for (let turn = 0; turn < outer.length; turn += 1) {
        const turned = [...outer.slice(turn), ...outer.slice(0, turn)]
        for (const [cutOut, expected] of [
            [[], 20],
            [[holes[1]], 19],
            [holes, 18]
        ]) {
            const { area, smallest, sides } = cover(points, turned, cutOut)
            assert.equal(area, expected, turned.join())
            assert.ok(smallest > 0, turned.join())
            for (const polygon of [outer, ...cutOut]) {
                assert.ok(
                    polygon.every((node, index) => sides.has(`${node},${polygon[(index + 1) % polygon.length]}`)),
                    turned.join()
                )
            }
        }
    }
})

test('a line that the outer polygon follows out and back again adds nothing', () => {
    const points = [...rectangle(0, 0, 4, 4), [2, 0], [2, -3], [3, -4]]
    for (const line of [
        [4, 5, 4],
        [4, 5, 6, 5, 4]
    ]) {
        const { area, smallest } = cover(points, [0, ...line, 1, 2, 3], [])
        assert.equal(area, 16)
        assert.ok(smallest > 0)
    }
})

test('a line to a hole stays an edge of the triangles on both sides', () => {
    const points = [...rectangle(0, 0, 4, 4), ...rectangle(1, 1, 2, 2)]
    const { area, smallest, sides } = cover(points, [0, 4, 7, 6, 5, 4, 0, 1, 2, 3], [])
    assert.equal(area, 12)
    assert.ok(smallest > 0)
    assert.ok(sides.has('0,4') && sides.has('4,0'))
})

test('an area in a hole of another one is divided as well', () => {
    // The polygon follows the hole and the area in it from their common corner.
    const points = [...rectangle(0, 0, 6, 6), ...rectangle(1, 1, 4, 4), ...rectangle(1, 1, 2, 2).slice(1), ...rectangle(1.5, 1.5, 1, 1)]
    const { area, smallest } = cover(points, [0, 4, 7, 6, 5, 4, 8, 9, 10, 4, 0, 1, 2, 3], [[11, 14, 13, 12]])
    assert.equal(area, 36 - 16 + 4 - 1)
    assert.ok(smallest > 0)
})

test('a chain of thousands of areas with holes is divided', () => {
    const count = 3000
    const steps = Array.from({ length: count }, (unused, index) => 2 * index)
    const points = [...steps.map((place) => [place, place]), [2 * count, 2 * count]]
    const right = steps.map((place) => points.push([place + 2, place]) - 1)
    const left = steps.map((place) => points.push([place, place + 2]) - 1)
    const outer = [...right.flatMap((node, index) => [index, node]), ...left.flatMap((node, index) => [node, index + 1]).reverse()]
    const holes = steps.map((place) =>
        rectangle(place + 0.5, place + 0.5, 1, 1)
            .map((point) => points.push(point) - 1)
            .reverse()
    )
    const { area, smallest } = cover(points, outer, holes)
    assert.ok(Math.abs(area - 3 * count) < 1e-6 * count)
    assert.ok(smallest > 0)
})

test('numbers of node pairs are found after many additions and removals', () => {
    const random = createRandom(4)
    const pairs = new NodePairs(2)
    const expected = new Map()
    for (let step = 0; step < 60_000; step += 1) {
        // The first half fills the table, the second half empties it again.
        const [first, second] = [Math.floor(90 * random()), Math.floor(90_000 * random()) % 97]
        const key = `${first},${second}`
        if (random() < (step < 30_000 ? 0.7 : 0.3)) {
            pairs.set(first, second, step)
            expected.set(key, step)
        } else {
            pairs.delete(first, second)
            expected.delete(key)
        }
        assert.equal(pairs.get(first, second), expected.get(key) ?? -1)
    }
    for (let first = 0; first < 90; first += 1) {
        for (let second = 0; second < 97; second += 1) {
            assert.equal(pairs.get(first, second), expected.get(`${first},${second}`) ?? -1, `${first}, ${second}`)
        }
    }
})

test('a refined region is a closed Delaunay mesh between its wires', () => {
    const sphere = { type: 'sphere', origin: [1, 2, 3], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 10 }
    const chart = new SurfaceChart(sphere, 1e-6)
    /**
     * Places a wire on the sphere.
     * @param {number[][]} polygon Longitudes and latitudes.
     * @returns {{uv: number[], position: number[]}[]} Nodes.
     */
    const place = (polygon) => polygon.map((uv) => ({ uv, position: chart.evaluate(uv).position }))
    for (const [deflection, sidesOfHole, fewest] of [
        [0.05, 10, 100],
        [0.0005, 100, 10_000]
    ]) {
        const holes = [
            [0.5, 0.2],
            [1.4, -0.3],
            [2.1, 0.5]
        ].map(([u, v]) => place(round(u, v, 0.2, sidesOfHole).toReversed()))
        const outer = place(round(1.3, 0.1, 1.3, 6 * sidesOfHole))
        const limits = { deflection, drift: Infinity, angle: 0.3, minimumSize: 0.1 * deflection }
        const mesh = new RegionMesh({ outer, holes }, chart, limits)
        mesh.refine()
        const { nodes, indices, boundaryNodeCount } = mesh
        const label = `${indices.length / 3} triangles with ${deflection}`
        assert.ok(mesh.isSimple && indices.length / 3 > fewest, label)
        assert.equal(indices.length / 3, 2 * nodes.length - boundaryNodeCount + 2 * holes.length - 2, label)
        const apexes = new Map()
        for (let corner = 0; corner < indices.length; corner += 1) {
            const start = corner - (corner % 3)
            const [first, second, apex] = [0, 1, 2].map((step) => indices[start + ((corner + step) % 3)])
            assert.ok(!apexes.has(`${first},${second}`), label)
            apexes.set(`${first},${second}`, { first, second, apex })
        }
        let sides = 0
        // The mesh compares distances of the surface, not of the parameters.
        const step = Math.ceil(outer.length / 32)
        const scale = chart.measureScale(outer.filter((node, index) => index % step === 0).map((node) => node.uv))
        /**
         * Measures the angle opposite to an edge.
         * @param {{first: number, second: number, apex: number}} edge Edge with the opposite corner of its triangle.
         * @returns {number} Angle in radians.
         */
        const angleOpposite = ({ first, second, apex }) => {
            const [from, to] = [first, second].map((node) => {
                return nodes[node].uv.map((value, axis) => (value - nodes[apex].uv[axis]) * scale[axis])
            })
            return Math.atan2(from[0] * to[1] - from[1] * to[0], from[0] * to[0] + from[1] * to[1])
        }
        for (const edge of apexes.values()) {
            const opposite = apexes.get(`${edge.second},${edge.first}`)
            if (!opposite) {
                sides += 1
                assert.ok(Math.max(edge.first, edge.second) < boundaryNodeCount, label)
                continue
            }
            assert.ok(angleOpposite(edge) + angleOpposite(opposite) < Math.PI + 1e-6, label)
        }
        assert.equal(sides, boundaryNodeCount, label)
        for (const { position, uv } of nodes) {
            assert.deepEqual(position, chart.evaluate(uv).position)
        }
    }
})

test('a border with very many nodes leaves the inside as fine as any other', () => {
    const sphere = { type: 'sphere', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 10 }
    const chart = new SurfaceChart(sphere, 1e-6)
    const outer = round(1, 0, 0.5, 101_000).map(([u, v], index) => {
        // A smooth line of so many nodes takes much longer, because nearly all of them lie on one circle.
        const uv = [u + 0.005 * Math.sin(7 * index), v]
        return { uv, position: chart.evaluate(uv).position }
    })
    const mesh = new RegionMesh({ outer, holes: [] }, chart, { deflection: 0.05, drift: Infinity, angle: 0.3, minimumSize: 0.005 })
    mesh.refine()
    const inner = mesh.nodes.slice(mesh.boundaryNodeCount)
    assert.equal(mesh.boundaryNodeCount, outer.length)
    assert.ok(
        inner.some(({ uv }) => Math.hypot(uv[0] - 1, uv[1]) < 0.2),
        `${inner.length} nodes inside`
    )
})
