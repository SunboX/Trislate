import assert from 'node:assert/strict'
import test from 'node:test'
import { SurfaceChart } from '../../../src/mesh/sampler/general/surface-chart.mjs'
import { TrimmedRegions } from '../../../src/mesh/sampler/general/trimmed-regions.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

const TAU = 2 * Math.PI
const HEIGHT = 10
const frame = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
const chart = new SurfaceChart({ type: 'cylinder', ...frame, radius: 1 }, 1e-6)
const ring = new SurfaceChart({ type: 'torus', ...frame, majorRadius: 5, minorRadius: 1.2 }, 1e-6)

/**
 * Joins the wires of one face.
 * @param {object[]} loops Rings and holes.
 * @param {SurfaceChart} [support=chart] Surface of the face.
 * @returns {{outer: object[], holes: object[][]}|null} Region, or null when the wires do not bound exactly one.
 */
function assemble(loops, support = chart) {
    return new TrimmedRegions(support, { deflection: 0.05, drift: Infinity, angle: 0.5, minimumSize: 1e-3 }).assemble(loops)
}

/**
 * Turns a polygon of the parameter plane into a wire.
 * @param {number[][]} uvs Corners.
 * @param {number} [turns=0] Turns around the axis.
 * @param {SurfaceChart} [support=chart] Surface of the face.
 * @returns {object} Wire with positions on the surface.
 */
function wire(uvs, turns = 0, support = chart) {
    return { nodes: uvs.map((uv) => ({ uv, position: support.evaluate(uv).position })), turns: [turns, 0] }
}

/**
 * Draws a wave around the cylinder.
 * @param {number} height Mean height.
 * @param {number} count Number of nodes.
 * @param {() => number} random Source of numbers between 0 and 1.
 * @returns {number[][]} Nodes of one turn in ascending order.
 */
function wave(height, count, random) {
    const [amplitude, waves, phase, start] = [random(), Math.ceil(4 * random()), TAU * random(), TAU * random()]
    return Array.from({ length: count }, (_, index) => {
        const angle = start + (TAU * index) / count
        return [angle, height + amplitude * Math.sin(waves * angle + phase)]
    })
}

/**
 * Draws a hole.
 * @param {number[]} center Center in the parameter plane.
 * @param {number[]} size Half of the width and of the height.
 * @param {number} count Number of nodes.
 * @returns {number[][]} Clockwise ellipse.
 */
function hole([u, v], [width, height], count) {
    return Array.from({ length: count }, (_, index) => {
        const angle = (-TAU * index) / count
        return [u + width * Math.cos(angle), v + height * Math.sin(angle)]
    })
}

/**
 * Draws staggered holes that do not touch each other. Together, they block every straight line across the area from three rows on.
 * @param {() => number} random Source of numbers between 0 and 1.
 * @param {number[]} rangeV Lowest and highest value across the rows.
 * @param {boolean} isRing Whether the holes can lie in any period of the second parameter as well.
 * @returns {number[][][]} Clockwise ellipses. Each one can lie any number of turns away from the others.
 */
function staggeredHoles(random, [low, high], isRing) {
    const [rows, columns] = [3, 4].map((least) => least + Math.floor(4 * random()))
    const pitch = [TAU / columns, (high - low) / rows]
    return Array.from({ length: rows * columns }, (_, index) => {
        const [row, column] = [Math.floor(index / columns), index % columns]
        // Neighboring rows are half a hole apart, so that one closes the gaps of the other.
        const center = [(column + (row % 2) / 2 + 0.06 * random()) * pitch[0], low + (row + 0.5) * pitch[1]]
        const turns = [Math.floor(7 * random()) - 3, isRing ? Math.floor(5 * random()) - 2 : 0]
        const size = [(0.3 + 0.16 * random()) * pitch[0], (0.25 + 0.2 * random()) * pitch[1]]
        return hole(
            center.map((value, axis) => value + turns[axis] * TAU),
            size,
            6 + Math.floor(12 * random())
        )
    })
}

/**
 * Tells on which side of a line a point lies.
 * @param {number[]} from Start of the line.
 * @param {number[]} to End of the line.
 * @param {number[]} point Point.
 * @returns {number} Side, or zero close to the line.
 */
function side(from, to, point) {
    const value = (to[0] - from[0]) * (point[1] - from[1]) - (to[1] - from[1]) * (point[0] - from[0])
    return Math.abs(value) < 1e-9 ? 0 : Math.sign(value)
}

/**
 * Lists the sides of a closed polygon.
 * @param {number[][]} polygon Corners.
 * @returns {number[][][]} Start and end of each side.
 */
function sidesOf(polygon) {
    return polygon.map((from, index) => [from, polygon[(index + 1) % polygon.length]])
}

/**
 * Counts the sides of holes that cross an outer polygon.
 * @param {number[][]} outer Outer polygon.
 * @param {number[][][]} holes Hole polygons in any period.
 * @param {number[]} [turnsV=[0]] Turns in the second parameter in which the holes are tested.
 * @returns {number} Number of crossings in five periods.
 */
function countCrossings(outer, holes, turnsV = [0]) {
    const shifts = [-2, -1, 0, 1, 2].flatMap((turn) => turnsV.map((turnV) => [turn * TAU, turnV * TAU]))
    const shifted = holes.flatMap((polygon) => shifts.map((shift) => polygon.map(([u, v]) => [u + shift[0], v + shift[1]])))
    let crossings = 0
    for (const [from, to] of sidesOf(outer)) {
        for (const [first, last] of shifted.flatMap(sidesOf)) {
            const isSplit = side(from, to, first) * side(from, to, last) < 0
            crossings += isSplit && side(first, last, from) * side(first, last, to) < 0 ? 1 : 0
        }
    }
    return crossings
}

/**
 * Measures a polygon.
 * @param {number[][]} polygon Corners.
 * @returns {number} Area, positive for a counterclockwise polygon.
 */
function areaOf(polygon) {
    return sidesOf(polygon).reduce((sum, [[x, y], [nextX, nextY]]) => sum + (x * nextY - nextX * y) / 2, 0)
}

/**
 * Tests the region between holes.
 * @param {{outer: object[], holes: object[][]}|null} region Outer polygon and the holes that no cut divides.
 * @param {number[][][]} holes All holes of the face.
 * @param {number} area Area of the parameter plane without the holes.
 * @param {string} name Name of the case.
 * @param {number[]} [turnsV=[0]] Turns in the second parameter in which the holes can lie.
 * @returns {void}
 */
function assertRegion(region, holes, area, name, turnsV = [0]) {
    assert.ok(region, name)
    const outer = region.outer.map((node) => node.uv)
    const inner = region.holes.map((polygon) => polygon.map((node) => node.uv))
    const [total, removed] = [[outer, ...inner], holes].map((polygons) => polygons.reduce((sum, polygon) => sum + areaOf(polygon), 0))
    assert.ok(Math.abs(total - area - removed) < 1e-6, `${name}: ${total} instead of ${area + removed}`)
    assert.equal(countCrossings(outer, holes, turnsV), 0, name)
    assert.equal(countCrossings(outer, [outer]), 0, `${name}: the outer polygon crosses itself or its copies`)
}

test('a band is cut open beside its holes', () => {
    let found = 0
    for (let seed = 1; seed <= 150; seed += 1) {
        const random = createRandom(seed)
        const [lower, upper] = [0, HEIGHT].map((height) => wave(height, 5 + Math.floor(30 * random()), random))
        const holes = Array.from({ length: 1 + Math.floor(8 * random()) }, () =>
            hole([TAU * random(), 2.5 + 5 * random()], [0.05 + 0.6 * random(), 0.2 + random()], 4 + Math.floor(20 * random()))
        )
        const region = assemble([wire(lower, 1), wire(upper.toReversed(), -1), ...holes.map((polygon) => wire(polygon))])
        if (!region) {
            continue
        }
        found += 1
        const outer = region.outer.map((node) => node.uv)
        assert.equal(countCrossings(outer, holes), 0, `Band ${seed}`)
        const expected = [upper, lower].map((ring) => ring.reduce((sum, [, v]) => sum + v, 0) / ring.length)
        assert.ok(Math.abs(areaOf(outer) - TAU * (expected[0] - expected[1])) < 1e-6, `Band ${seed}`)
        assert.equal(region.holes.length, holes.length)
    }
    assert.ok(found > 100, String(found))
})

test('a seam passes the only gap between holes, however long the sides beside it are', () => {
    const count = 24
    const [lower, upper] = [0, HEIGHT].map((height) => Array.from({ length: count }, (_, index) => [(TAU * index) / count, height]))
    const rings = [wire(lower, 1), wire(upper.toReversed(), -1)]
    for (let gap = 0; gap < count; gap += 1) {
        // One flat hole around almost the whole cylinder leaves a single line free. It has two long sides and starts before the band.
        const [from, to] = [(TAU * (gap + 0.4)) / count - TAU, (TAU * (gap - 0.4)) / count]
        const wall = [
            [from, 4],
            [from, 6],
            [to, 6],
            [to, 4]
        ]
        const small = Array.from({ length: 12 }, (_, index) => hole([from + ((to - from) * (index + 0.5)) / 12, 2], [0.05, 0.5], 6))
        const region = assemble([...rings, ...[wall, ...small].map((polygon) => wire(polygon))])
        assert.ok(region, `Gap ${gap}`)
        assert.ok(Math.abs((((region.outer[0].uv[0] - (TAU * gap) / count) / TAU) % 1) * TAU) < 1e-9, `Gap ${gap}: ${region.outer[0].uv}`)
    }
})

test('a cut leads from hole to hole where no straight line across a band is free', () => {
    const count = 16
    const [lower, upper] = [0, HEIGHT].map((height) => Array.from({ length: count }, (_, index) => [(TAU * index) / count, height]))
    const rings = [wire(lower, 1), wire(upper.toReversed(), -1)]
    // Two rows of holes overlap along the band.
    const rows = Array.from({ length: 8 }, (_, index) => hole([(TAU * index) / 8, index % 2 ? 3 : 7], [0.5, 1], 12))
    const region = assemble([...rings, ...rows.map((polygon) => wire(polygon))])
    assert.ok(region.holes.length < rows.length, 'The cut passes some of the holes')
    // One hole less leaves a straight line free, and the cut takes it.
    assert.equal(assemble([...rings, ...rows.slice(1).map((polygon) => wire(polygon))]).holes.length, rows.length - 1)
    for (let seed = 1; seed <= 120; seed += 1) {
        const random = createRandom(seed)
        const holes = staggeredHoles(random, [0.5, HEIGHT - 0.5], false)
        assertRegion(assemble([...rings, ...holes.map((polygon) => wire(polygon))]), holes, TAU * HEIGHT, `Band ${seed}`)
    }
})

test('two cuts through staggered holes unroll a ring', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
        const random = createRandom(seed)
        const holes = staggeredHoles(random, [0, TAU], true)
        const region = assemble(
            holes.map((polygon) => wire(polygon, 0, ring)),
            ring
        )
        assertRegion(region, holes, TAU ** 2, `Ring ${seed}`, [-3, -2, -1, 0, 1, 2, 3])
    }
})
