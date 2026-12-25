import assert from 'node:assert/strict'
import test from 'node:test'
import { healPlanarAnalyticWireIntersections } from '../../../src/brep/planar/healing/analytic-wire-intersection-healing.mjs'
import { BoxSequence, WireIntersectionBounds } from '../../../src/brep/planar/healing/intersection-repair.mjs'
import { PlanarWireIntersectionCuts } from '../../../src/brep/planar/healing/wire-intersection-cuts.mjs'
import { createPlanarWireClassifier } from '../../../src/brep/planar/wires/wire-explorer.mjs'
import { transferPlanarFaceWires } from '../../../src/brep/planar/wires/wire-transfer.mjs'
import { resolveFaceWireDisposition } from '../../../src/brep/topology/faces/face-bounds.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PcurveWireOrder } from '../../../src/mesh/sampler/pcurves/wire-order.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

const TAU = 2 * Math.PI
const settings = { lengthUnitScale: 1, modelPrecision: 1e-4 }

/**
 * Shuffles a list.
 * @template T
 * @param {T[]} values Values.
 * @param {() => number} random Source of numbers between 0 and 1.
 * @returns {T[]} New list.
 */
function shuffle(values, random) {
    const result = values.slice()
    for (let index = result.length - 1; index > 0; index -= 1) {
        const other = Math.floor(random() * (index + 1))
        ;[result[index], result[other]] = [result[other], result[index]]
    }
    return result
}

/**
 * Draws a wavy ring.
 * @param {number[]} center Center.
 * @param {number} radius Mean radius.
 * @param {number} count Number of corners.
 * @param {number} [phase=0] Phase of the wave.
 * @returns {number[][]} Counterclockwise corners.
 */
function ring([x, y], radius, count, phase = 0) {
    return Array.from({ length: count }, (_, index) => {
        const angle = (TAU * index) / count
        const distance = radius * (1 + 0.1 * Math.sin(5 * angle + phase))
        return [x + distance * Math.cos(angle), y + distance * Math.sin(angle)]
    })
}

/**
 * Turns a polygon into the edge evaluators of a wire.
 * @param {number[][]} corners Corners in wire direction.
 * @returns {object[]} Straight edges.
 */
function wire(corners) {
    return corners.map((start, index) => {
        const end = corners[(index + 1) % corners.length]
        const length = Math.hypot(end[0] - start[0], end[1] - start[1])
        const direction = [(end[0] - start[0]) / length, (end[1] - start[1]) / length]
        const curve = { type: 'line', origin: [...start, 0], direction: [...direction, 0] }
        return {
            curve,
            pcurve: curve,
            curveType: 'line',
            range: [0, length],
            reversed: false,
            /**
             * Evaluates the edge.
             * @param {number} parameter Distance from its start.
             * @returns {number[]} Point.
             */
            value2d: (parameter) => [start[0] + direction[0] * parameter, start[1] + direction[1] * parameter]
        }
    })
}

/**
 * Transfers a planar face without the repair of crossing wires.
 * @param {number[][]} points XYZ of all vertices.
 * @param {number[][]} loops Vertices of each wire.
 * @param {object[]} [edgeCurves=[]] Splines, by the index of their first vertex. All other edges are lines.
 * @returns {object} Face.
 */
function transferFace(points, loops, edgeCurves = []) {
    const { bytes } = createPlanarWireFixture(points, loops, { edgeCurves, lengthUncertainty: settings.modelPrecision })
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const shape = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    return PlanarTopology.build(document, shape, { fixPlanarIntersections: false }).faces[0]
}

/**
 * Divides a bent line.
 * @param {number[]} start XYZ of the start.
 * @param {number[]} end XYZ of the end.
 * @param {number} rise Largest distance from the straight line, in Y.
 * @param {number} count Number of segments.
 * @returns {number[][]} Points without the end.
 */
function chain(start, end, rise, count) {
    return Array.from({ length: count }, (_, index) => {
        const share = index / count
        const [x, y] = start.map((value, axis) => value + share * (end[axis] - value))
        return [x, y + rise * Math.sin(Math.PI * share), 0]
    })
}

test('the edges of a wire are brought into order from any start, order and direction', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
        const random = createRandom(seed)
        const corners = ring([3, -2], 4, 4 + Math.floor(60 * random()), seed)
        const edges = shuffle(
            corners.map((start, index) => [start, corners[(index + 1) % corners.length]]),
            random
        )
        // Some edges are stored against the direction of the wire. Small gaps remain between all of them.
        const stored = edges.map((edge) =>
            (random() < 0.2 ? edge.toReversed() : edge).map((point) => point.map((value) => value + 1e-9 * random()))
        )
        const order = PcurveWireOrder.resolvePcurveWireOrder(
            stored.map(([begin]) => begin),
            stored.map(([, end]) => end)
        )
        assert.deepEqual(
            order.map(Math.abs).toSorted((left, right) => left - right),
            stored.map((_, index) => index + 1)
        )
        const walked = order.map((edge) => (edge > 0 ? stored[edge - 1] : stored[-edge - 1].toReversed()))
        for (const [index, [, end]] of walked.entries()) {
            const [start] = walked[(index + 1) % walked.length]
            assert.ok(Math.hypot(end[0] - start[0], end[1] - start[1]) < 1e-8, `Wire ${seed}, edge ${index}`)
        }
    }
})

test('the first edge that continues a wire wins over later ones', () => {
    // Three loops meet at the origin. Each one starts and ends there.
    const loops = [0, 1, 2].map((index) => {
        const [first, second] = [index * 2, index * 2 + 1].map((step) => [Math.cos(step), Math.sin(step)])
        return [
            [[0, 0], first],
            [first, second],
            [second, [0, 0]]
        ]
    })
    /**
     * Orders edges that run in the direction of their loops.
     * @param {number[][][]} edges Start and end of each edge.
     * @returns {number[]} Signed one-based order.
     */
    const resolve = (edges) =>
        PcurveWireOrder.resolvePcurveWireOrder(
            edges.map(([begin]) => begin),
            edges.map(([, end]) => end)
        )
    assert.deepEqual(resolve(loops.flat()), [1, 2, 3, 4, 5, 6, 7, 8, 9])
    // The third loop is stored before the second one, and its edges are not in order.
    assert.deepEqual(resolve([...loops[0], loops[2][2], loops[2][0], loops[2][1], ...loops[1]]), [1, 2, 3, 5, 6, 4, 7, 8, 9])
})

test('a wire that is already in order needs only a few comparisons per edge', () => {
    const count = 20_000
    const corners = ring([0, 0], 100, count)
    let reads = 0
    const begins = new Proxy(corners, {
        /**
         * Counts the points that the search reads.
         * @param {number[][]} target Starts of the edges.
         * @param {string|symbol} key Property name.
         * @returns {unknown} Property value.
         */
        get(target, key) {
            reads += /^\d+$/.test(String(key)) ? 1 : 0
            return target[key]
        }
    })
    const order = PcurveWireOrder.resolvePcurveWireOrder(
        begins,
        corners.map((_, index) => corners[(index + 1) % count])
    )
    assert.ok(order.every((edge, index) => edge === index + 1))
    assert.ok(reads < 10 * count, `${reads} reads for ${count} edges`)
})

test('the search through the boxes of a sequence finds the same boxes as a comparison with each of them', () => {
    const gap = WireIntersectionBounds.PAIR_GAP
    for (let seed = 1; seed <= 80; seed += 1) {
        const random = createRandom(seed)
        const count = Math.floor(700 * random() ** 3)
        const size = 0.02 + 0.3 * random()
        // Consecutive boxes lie beside each other in some of the sequences.
        const isPath = random() < 0.7
        let position = [0.5, 0.5]
        /**
         * Draws a box. Some have no bounds on one axis, and some are missing.
         * @returns {{min: number[], max: number[]}|null|undefined} Box.
         */
        const createBox = () => {
            position = position.map((value) => (isPath ? value + size * (random() - 0.5) : random()))
            if (random() < 0.01) {
                return random() < 0.5 ? null : undefined
            }
            const box = { min: position.slice(), max: position.map((value) => value + size * random()) }
            if (random() < 0.01) {
                box[random() < 0.5 ? 'min' : 'max'][random() < 0.5 ? 0 : 1] = NaN
            }
            return box
        }
        const boxes = Array.from({ length: count }, createBox)
        const sequence = new BoxSequence(boxes, gap)
        assert.equal(sequence.length, count)
        for (const box of [...Array.from({ length: 20 }, createBox), ...boxes.slice(0, 5), null, undefined]) {
            const expected = boxes.flatMap((other, index) =>
                WireIntersectionBounds.planarIntersectionBoxesDisjoint(box, other) ? [] : [index]
            )
            const found = []
            for (let index = sequence.next(box, 0); index < count; index = sequence.next(box, index + 1)) {
                found.push(index)
            }
            assert.deepEqual(found, expected, `Sequence ${seed}`)
            const start = Math.floor(count * random())
            assert.equal(sequence.next(box, start), expected.find((index) => index >= start) ?? count, `Sequence ${seed} from ${start}`)
        }
        const known = boxes.every((box) => box && [...box.min, ...box.max].every(Number.isFinite))
        if (count > 0 && known) {
            assert.deepEqual(sequence.bounds, {
                min: [0, 1].map((axis) => Math.min(...boxes.map((box) => box.min[axis]))),
                max: [0, 1].map((axis) => Math.max(...boxes.map((box) => box.max[axis])))
            })
        }
    }
})

test('a box sequence keeps its boxes when their owners change', () => {
    const boxes = Array.from({ length: 30 }, (_, index) => ({ min: [index, 0], max: [index + 0.5, 1] }))
    const sequence = new BoxSequence(boxes, 0)
    const probe = { min: [20.1, 0.5], max: [20.2, 0.6] }
    assert.equal(sequence.next(probe, 0), 20)
    for (const box of boxes) {
        box.min[0] += 100
        box.max[0] += 100
    }
    assert.equal(sequence.next(probe, 0), 20)
    assert.equal(new BoxSequence(boxes, 0).next(probe, 0), 30)
    assert.equal(new BoxSequence([], 0).next(probe, 0), 0)
})

test('wires with many edges are grouped by the material that they enclose', () => {
    for (const origin of [0, 40_000]) {
        for (let seed = 1; seed <= 12; seed += 1) {
            const random = createRandom(seed)
            const count = 20 + Math.floor(200 * random())
            // Two plates with holes lie beside each other.
            const plates = [0, 30].map((x) => ring([origin + x, origin], 10, count, seed))
            const holes = [0, 30].flatMap((x) =>
                Array.from({ length: 6 }, (_, index) => {
                    const angle = (TAU * index) / 6
                    return ring([origin + x + 6 * Math.cos(angle), origin + 6 * Math.sin(angle)], 1.5, 3 + Math.floor(40 * random()), index)
                })
            )
            const polygons = [...plates, ...holes]
            const isTurned = polygons.map(() => random() < 0.5)
            const wires = polygons.map((polygon, index) => wire(isTurned[index] ? polygon.toReversed() : polygon))
            const { reversed, groups } = resolveFaceWireDisposition(wires)
            const message = `${count} edges at ${origin}`
            // A hole has the other direction than an outline.
            assert.deepEqual(
                reversed,
                isTurned.map((value, index) => (index > 1 ? !value : value)),
                message
            )
            assert.deepEqual(
                groups,
                [
                    [0, 2, 3, 4, 5, 6, 7],
                    [1, 8, 9, 10, 11, 12, 13]
                ],
                message
            )
        }
    }
})

test('all points beyond the reach of a wire have the state that the wire gives them', () => {
    for (const origin of [0, 25_000]) {
        for (const [count, isReversed] of [
            [5, false],
            [90, true],
            [400, false]
        ]) {
            const corners = ring([origin, origin], 3, count, 1)
            const edges = wire(isReversed ? corners.toReversed() : corners)
            const classifier = createPlanarWireClassifier(edges, { retainPolygon: true })
            const reach = classifier.resolveReach()
            assert.ok(reach.min.every((value, axis) => value < Math.min(...corners.map((corner) => corner[axis]))))
            assert.ok(reach.max.every((value, axis) => value > Math.max(...corners.map((corner) => corner[axis]))))
            const random = createRandom(count)
            for (let index = 0; index < 400; index += 1) {
                const point = [0, 1].map(() => origin + 12 * (random() - 0.5))
                const isBeyond = point.some((value, axis) => value < reach.min[axis] || value > reach.max[axis])
                if (isBeyond) {
                    assert.equal(classifier.classify(point), reach.outside, `${point}`)
                }
            }
        }
    }
})

test('two edges of an outline are cut at their crossing, however many edges lie between them', () => {
    const cuts = [1, 5, 40, 400].map((count) => {
        const right = chain([6, 5, 0], [0, 5, 0], 2, count)
        const left = chain([6, 0, 0], [0, 0, 0], -2, count)
        const points = [[0, 0, 0], ...right, [0, 5, 0], ...left]
        const edgeCurves = []
        edgeCurves[0] = { type: 'bspline', poles: [points[0], [2, 1.8, 0], [4, 3.8, 0], points[1]] }
        edgeCurves[count + 1] = { type: 'bspline', poles: [points[count + 1], [2, 3, 0], [4, 1.7, 0], points[count + 2]] }
        const face = transferFace(points, [points.map((_, index) => index)], edgeCurves)
        const [edges] = transferPlanarFaceWires(face, settings)
        const known = new Set(edges.map((edge) => edge.id))
        const result = PlanarWireIntersectionCuts.fixPlanarWireIntersections(edges)
        assert.equal(result.changed, true)
        assert.equal(result.edges.length, points.length + 2)
        return result.edges.filter((edge) => !known.has(edge.id)).map((edge) => edge.vertices.map((vertex) => vertex.point))
    })
    assert.equal(cuts[0].length, 4)
    for (const other of cuts.slice(1)) {
        assert.deepEqual(other, cuts[0])
    }
})

test('a hole that crosses the outline is cut there, however many edges both have', () => {
    for (const count of [1, 5, 40, 400]) {
        const outline = [[0, 0, 0], [10, 0, 0], ...chain([10, 8, 0], [0, 8, 0], 1, count), [0, 8, 0]]
        // The hole has a vertical side beside each crossing in the coarse case, and short sides around it in the others.
        const hole = Array.from({ length: 4 * count }, (_, index) => {
            const angle = (TAU * (index + 0.5)) / (4 * count)
            return [5 + 2 * Math.sin(angle), 1 + 2 * Math.cos(angle), 0]
        })
        const points = [...outline, ...hole]
        const face = transferFace(points, [outline.map((_, index) => index), hole.map((_, index) => outline.length + index)])
        const healed = healPlanarAnalyticWireIntersections(face, { correctOrientation: false, ...settings })
        assert.deepEqual(
            healed.bounds.map((bound) => bound.edges.length),
            [outline.length + 2, hole.length + 2]
        )
        const known = new Set(face.bounds.flatMap((bound) => bound.edges.map((edge) => edge.startVertexId)))
        const added = healed.bounds.map((bound) => bound.edges.filter((edge) => !known.has(edge.startVertexId)))
        // Both wires share the new vertices.
        const [vertices, others] = added.map((edges) => edges.map((edge) => edge.startVertexId).toSorted((left, right) => left - right))
        assert.deepEqual(vertices, others)
        const crossings = added[0].map((edge) => edge.start)
        assert.equal(crossings.length, 2)
        assert.ok(crossings.every(([, y]) => Math.abs(y) < 1e-9))
        assert.ok(Math.abs(crossings[0][0] + crossings[1][0] - 10) < 1e-9, String(crossings))
    }
})
