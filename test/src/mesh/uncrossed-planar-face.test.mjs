import assert from 'node:assert/strict'
import test from 'node:test'
import { UncrossedPlanarFace } from '../../../src/mesh/sampler/triangulation/mesh-face-checker.mjs'
import { PlanarOutlines } from '../helpers/planar-outlines.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

const budget = { linearDeflection: 0.02, angularDeflection: 0.5 }
const SQUARE = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1]
]

/**
 * Draws a wire around a center from lines and arcs, some of them longer than a half circle.
 * @param {() => number} random Source of random numbers.
 * @param {number[]} center Center of the wire.
 * @param {number} size Largest distance of a corner from the center.
 * @returns {(offset?: number[]) => import('../helpers/planar-outlines.mjs').OutlineEdge[]} Builder of the closed wire, which can cross
 *     itself. The offset moves its first corner or its circle.
 */
function drawWire(random, center, size) {
    if (random() < 0.2) {
        const [radius, turn, angle] = [size * (0.5 + random() / 2), random() < 0.5 ? 1 : -1, 6 * random()]
        return ([u, v] = [0, 0]) => PlanarOutlines.circle([center[0] + u, center[1] + v], radius, turn, angle)
    }
    const count = 2 + Math.floor(5 * random())
    const [first, ...others] = Array.from({ length: count }, (unused, index) => {
        const angle = (2 * Math.PI * (index + 0.7 * random())) / count
        const distance = size * (0.4 + 0.6 * random())
        return [center[0] + distance * Math.cos(angle), center[1] + distance * Math.sin(angle)]
    })
    const bulges = [first, ...others].map(() => (random() < 0.5 ? 0 : (random() < 0.8 ? 0.7 : 2) * (2 * random() - 1)))
    return ([u, v] = [0, 0]) => PlanarOutlines.wire([[first[0] + u, first[1] + v], ...others], bulges)
}

/**
 * Draws a face with up to three holes that can touch or cross each other.
 * @param {() => number} random Source of random numbers.
 * @returns {(share?: number) => import('../helpers/planar-outlines.mjs').OutlineEdge[][]} Builder of the wires. With a growing share,
 *     the first corner or circle of one wire moves across the face.
 */
function drawFace(random) {
    const holes = Array.from({ length: Math.floor(4 * random()) }, () =>
        drawWire(random, [10 * random() - 5, 10 * random() - 5], 0.3 + 2 * random())
    )
    const wires = [drawWire(random, [0, 0], 10), ...holes]
    const moving = Math.floor(wires.length * random())
    const path = [60 * random() - 30, 60 * random() - 30]
    return (share = 0) => wires.map((build, index) => build(index === moving ? path.map((value) => value * share) : undefined))
}

/**
 * Tests whether the proof covers a face.
 * @param {import('../helpers/planar-outlines.mjs').OutlineEdge[][]} wires Wires of the face.
 * @param {object} [settings=budget] Deflections of the edge polygons.
 * @returns {boolean} Whether no allowed polygon can have a crossing.
 */
function isProven(wires, settings = budget) {
    return UncrossedPlanarFace.isProven(PlanarOutlines.describe(wires), new Map(), settings)
}

/**
 * Looks for a crossing in several allowed polygons of a face.
 * @param {import('../helpers/planar-outlines.mjs').OutlineEdge[][]} wires Wires of the face.
 * @param {number} count Number of random polygons.
 * @param {() => number} random Source of random numbers.
 * @param {object} [settings=budget] Deflections of the edge polygons.
 * @returns {boolean} Whether at least one polygon has a crossing.
 */
function canCross(wires, count, random, settings = budget) {
    return Array.from({ length: count }).some(() =>
        PlanarOutlines.hasCrossing(wires.map((wire) => PlanarOutlines.tessellateWire(wire, settings, random)))
    )
}

test('no polygon of a proven face has a crossing', () => {
    const random = createRandom(20261223)
    const counts = { proven: 0, crossing: 0, open: 0 }
    for (let index = 0; index < 1500; index += 1) {
        const distance = [0, 0, 1e-4, 1e-2][index % 4]
        const wires = drawFace(random)().map((wire) => PlanarOutlines.displace(wire, distance, random))
        const settings = { linearDeflection: 0.005 * 10 ** (2 * random()), angularDeflection: 0.1 + 0.9 * random() }
        const crossing = canCross(wires, 6, random, settings)
        const proven = isProven(wires, settings)
        assert.ok(!(proven && crossing), `Face ${index}: ${JSON.stringify({ wires, settings })}`)
        counts[crossing ? 'crossing' : proven ? 'proven' : 'open'] += 1
    }
    // Both results have to be frequent. A face without a crossing stays open only when it comes close to one.
    assert.ok(counts.proven > 300 && counts.crossing > 300 && counts.open < counts.proven, JSON.stringify(counts))
})

test('no polygon has a crossing where the proof only just succeeds', () => {
    const random = createRandom(7)
    const limits = [0, 0, 0]
    for (let index = 0; index < 3600; index += 1) {
        const draw = drawFace(random)
        const kind = index % limits.length
        const distance = [0, 1e-3, 4e-3][kind]
        /**
         * Builds the face. The same seed keeps every vertex at its place beside the curves while one of them moves.
         * @param {number} share Position of the moving curve between a proven face and an open one.
         * @returns {import('../helpers/planar-outlines.mjs').OutlineEdge[][]} Wires with displaced vertices.
         */
        const build = (share) => draw(share).map((wire) => PlanarOutlines.displace(wire, distance, createRandom(index)))
        const settings = { linearDeflection: 0.005 * 10 ** (2 * random()), angularDeflection: 0.1 + 0.9 * random() }
        let [proven, open] = [0, 1]
        if (!isProven(build(proven), settings) || isProven(build(open), settings)) {
            continue
        }
        for (let step = 0; step < 40; step += 1) {
            const middle = (proven + open) / 2
            if (isProven(build(middle), settings)) {
                proven = middle
            } else {
                open = middle
            }
        }
        limits[kind] += 1
        assert.equal(canCross(build(proven), 12, random, settings), false, `Face ${index} at ${proven}: ${JSON.stringify(settings)}`)
    }
    assert.ok(Math.min(...limits) > 80, String(limits))
})

test('two curves can come as close to each other as their polygons allow', () => {
    /**
     * Builds a square around the origin.
     * @param {number} size Half of its width.
     * @param {number} [shift=0] Displacement along the first axis.
     * @returns {import('../helpers/planar-outlines.mjs').OutlineEdge[]} Wire of four lines.
     */
    const square = (size, shift = 0) => PlanarOutlines.wire(SQUARE.map(([u, v]) => [size * u + shift, size * v]))
    // The middle of the longest chord lies this far inside the circle.
    const inner = 10 * Math.cos(budget.angularDeflection / 2)
    /** @type {[string, (distance: number) => import('../helpers/planar-outlines.mjs').OutlineEdge[][]][]} */
    const pairs = [
        ['a line beside a line', (distance) => [square(5), square(3, 8 + distance)]],
        ['a circle beside a line', (distance) => [square(5), PlanarOutlines.circle([3 - distance, 1], 2)]],
        ['a circle beside a circle', (distance) => [PlanarOutlines.circle([-2, 0], 2), PlanarOutlines.circle([3 + distance, 0], 3)]],
        [
            'a circle in the chords of a circle',
            (distance) => [PlanarOutlines.circle([0, 0], 10), PlanarOutlines.circle([0, 0], inner - distance)]
        ],
        ['a line in the chords of a circle', (distance) => [PlanarOutlines.circle([0, 0], 10), square((inner - distance) / Math.SQRT2)]]
    ]
    for (const [name, build] of pairs) {
        assert.equal(isProven(build(1e-4)), true, name)
        assert.equal(isProven(build(0)), false, name)
        assert.equal(isProven(build(-1e-4)), false, name)
    }
})

test('the usual outlines have a proof', () => {
    const plate = PlanarOutlines.rounded(
        [
            [0, 0],
            [30, 0],
            [30, 20],
            [0, 20]
        ],
        4
    )
    const slot = PlanarOutlines.wire(
        [
            [8, 8],
            [16, 8],
            [16, 12],
            [8, 12]
        ],
        [0, 1, 0, 1]
    )
    const half = PlanarOutlines.wire(
        [
            [20, 8],
            [24, 8]
        ],
        [1, 0]
    )
    const lens = PlanarOutlines.wire(
        [
            [20, 14],
            [24, 14]
        ],
        [0.4, 0.4]
    )
    const hole = PlanarOutlines.circle([5, 5], 2, -1)
    for (const wires of [[plate], [slot], [half], [lens], [hole], [plate, slot, half, lens, hole]]) {
        assert.equal(isProven(wires), true)
    }
    // Both edges of a sickle turn away from the straight line between their ends to the same side.
    assert.equal(
        isProven([
            PlanarOutlines.wire(
                [
                    [20, 14],
                    [24, 14]
                ],
                [0.4, -0.2]
            )
        ]),
        false
    )
    // A wire of only two segments needs more nodes.
    assert.equal(
        isProven([
            PlanarOutlines.wire([
                [0, 0],
                [10, 0]
            ])
        ]),
        false
    )
})

test('placement, unit and curve direction do not change the proof', () => {
    const random = createRandom(3)
    const plane = { origin: [3, -7, 11], xAxis: [0.36, 0.48, -0.8], yAxis: [-0.8, 0.6, 0], zAxis: [0.48, 0.64, 0.6] }
    const results = new Set()
    for (let index = 0; index < 400; index += 1) {
        const wires = drawFace(random)()
        const expected = isProven(wires)
        results.add(expected)
        const placed = PlanarOutlines.describe(wires, plane, (edge) => (edge + index) % 3 === 0)
        assert.equal(UncrossedPlanarFace.isProven(placed, new Map(), budget), expected, String(index))
        const inches = { lengthUnitScale: 25.4, linearDeflection: budget.linearDeflection, angularDeflection: budget.angularDeflection }
        assert.equal(UncrossedPlanarFace.isProven(placed, new Map(), inches), expected, String(index))
    }
    assert.equal(results.size, 2)
})

test('the proof covers lines and circles between shared vertices only', () => {
    const outline = PlanarOutlines.wire(
        [
            [0, 0],
            [10, 0],
            [10, 10]
        ],
        [0, 0.3, 0]
    )
    /**
     * Tests the outline after a change to its record.
     * @param {(edges: object[], face: object) => void} change Changes the edges of the only wire or their face.
     * @param {object} [settings=budget] Deflections of the edge polygons.
     * @param {Map<number, object[]>} [owners] Faces at each edge.
     * @returns {boolean} Whether the face still has a proof.
     */
    function check(change, settings = budget, owners = new Map()) {
        const face = PlanarOutlines.describe([outline])
        change(face.faceBoundEdges[0], face)
        return UncrossedPlanarFace.isProven(face, owners, settings)
    }
    /**
     * Leaves a face as it is.
     * @returns {void}
     */
    const keep = () => {}
    assert.equal(check(keep), true)
    for (const angularDeflection of [0, 1.01, NaN, undefined]) {
        assert.equal(check(keep, { ...budget, angularDeflection }), false)
    }
    assert.equal(
        check((edges, face) => (face.surface = { ...face.surface, type: 'cylinder', radius: 3 })),
        false
    )
    // Other curves, and intervals that do not end at the vertices.
    for (const change of [
        ([line]) => (line.curveDescriptor = { ...line.curveDescriptor, type: 'ellipse' }),
        ([line]) => (line.curveDescriptor = { ...line.curveDescriptor, type: 'bspline_curve' }),
        ([line]) => (line.transferredParameterRange = [0, 10]),
        ([, circle]) => (circle.workingParameterRange = [0, 1])
    ]) {
        assert.equal(check(change), false, String(change))
    }
    /**
     * Turns a curve out of the plane.
     * @param {number} angle Angle to the plane in radians.
     * @returns {{line: (edges: object[]) => void, circle: (edges: object[]) => void}} Changes of the first line or circle.
     */
    const tilt = (angle) => ({
        line: ([line]) => (line.curveDescriptor.direction = [Math.cos(angle), 0, Math.sin(angle)]),
        circle: ([, { curveDescriptor }]) => (curveDescriptor.zAxis = [0, Math.sin(angle), Math.cos(angle)])
    })
    assert.deepEqual([check(tilt(1e-4).line), check(tilt(1e-3).line)], [true, false])
    assert.deepEqual([check(tilt(1e-5).circle), check(tilt(1e-4).circle)], [true, false])
    // Joints without a common vertex.
    assert.equal(
        check(([line]) => (line.endVertexId = 5)),
        false
    )
    assert.equal(
        check((edges) => edges.forEach((edge) => Object.assign(edge, { startVertexId: undefined, endVertexId: undefined }))),
        false
    )
})

test('a face that divides an open circle edge at any place excludes the proof', () => {
    const outlines = {
        open: PlanarOutlines.wire(
            [
                [0, 0],
                [10, 0]
            ],
            [1, 0]
        ),
        closed: PlanarOutlines.circle([0, 0], 5)
    }
    /**
     * Tests a face whose first edge belongs to another face as well.
     * @param {'open'|'closed'} kind Half disk or disk.
     * @param {string} type Surface type of the other face.
     * @param {number} [faceBoundCount=1] Number of its wires.
     * @returns {boolean} Whether the planar face has a proof.
     */
    function check(kind, type, faceBoundCount = 1) {
        const face = PlanarOutlines.describe([outlines[kind]])
        const own = { surface: face.surface, faceBoundCount: 1 }
        return UncrossedPlanarFace.isProven(face, new Map([[1, [own, { surface: { type }, faceBoundCount }]]]), budget)
    }
    for (const type of ['sphere', 'torus', 'bspline_surface', 'linear_extrusion']) {
        assert.equal(check('open', type), false, type)
        assert.equal(check('closed', type), true, type)
    }
    for (const type of ['cylinder', 'cone']) {
        assert.deepEqual([check('open', type), check('open', type, 2), check('closed', type, 2)], [true, false, true], type)
    }
})
