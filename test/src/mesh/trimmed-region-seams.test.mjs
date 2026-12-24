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
