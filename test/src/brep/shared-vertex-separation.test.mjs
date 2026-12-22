import assert from 'node:assert/strict'
import test from 'node:test'

import { AdjacentPlanarWireHealing } from '../../../src/brep/planar/healing/adjacent-wire-healing.mjs'
import { SharedVertexSeparation } from '../../../src/brep/planar/healing/shared-vertex-separation.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'

/**
 * Creates a straight pcurve through two points.
 * @param {number[]} from UV point at the lower parameter.
 * @param {number[]} to UV point at the upper parameter.
 * @param {number} [offset=0] Lower parameter.
 * @returns {{pcurve: object, range: number[]}} Line with a unit direction and its trim.
 */
function line(from, to, offset = 0) {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1])
    const direction = [(to[0] - from[0]) / length, (to[1] - from[1]) / length]
    return {
        pcurve: { type: 'line', origin: [from[0] - offset * direction[0], from[1] - offset * direction[1]], direction },
        range: [offset, offset + length]
    }
}

/**
 * Creates a clamped B-spline pcurve.
 * @param {number[][]} controlPoints UV control points.
 * @param {{degree?: number, knots?: number[], multiplicities?: number[], weights?: number[]}} [options={}] Knots and weights.
 *     Without knots the curve is one Bézier segment over the unit interval.
 * @returns {{pcurve: object, range: number[]}} Curve and its complete domain.
 */
function spline(controlPoints, options = {}) {
    const { degree = controlPoints.length - 1, knots = [0, 1], multiplicities = [degree + 1, degree + 1], weights } = options
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const domain = [knots[0], knots.at(-1)]
    const pcurve = {
        type: 'bspline_curve',
        degree,
        controlPoints,
        knots,
        multiplicities,
        knotVector,
        domain,
        ...(weights ? { weights } : {})
    }
    return { pcurve, range: domain }
}

/**
 * Creates an edge occurrence as the wire repair receives it.
 * @param {{pcurve: object, range: number[]}} support Pcurve and its trim.
 * @param {{id?: number, reversed?: boolean, vertices?: object[], stretch?: number[], lift?: number, sharedParameter?: boolean}} [options={}]
 *     Edge id, wire orientation, vertices in wire order, 3D lengths of the two UV units, distance of the 3D curve from the plane and
 *     whether both curves share their parameters. Missing vertices lie exactly on the ends of the edge.
 * @returns {object} Edge with its evaluators.
 */
function createEdge({ pcurve, range }, { id = 1, reversed = false, vertices, stretch = [1, 1], lift = 0, sharedParameter = true } = {}) {
    const lifted = pcurve.type === 'line' ? null : { ...pcurve, controlPoints: pcurve.controlPoints.map((point) => [...point, 0]) }
    /**
     * Evaluates the pcurve.
     * @param {number} parameter Curve parameter.
     * @returns {number[]} UV point.
     */
    const value2d = (parameter) =>
        lifted
            ? BsplineCurve.evaluateAdaptorPoint(lifted, parameter, pcurve.domain).slice(0, 2)
            : pcurve.origin.map((value, axis) => value + parameter * pcurve.direction[axis])
    /**
     * Evaluates the edge in space.
     * @param {number} parameter Curve parameter.
     * @returns {number[]} XYZ point.
     */
    const value3d = (parameter) => [...value2d(parameter).map((value, axis) => value * stretch[axis]), lift]
    /**
     * Evaluates the derivatives that the intersection of two curves needs.
     * @param {number} parameter Curve parameter.
     * @returns {{point: number[], d1: number[], d2: number[]}} UV position and derivatives.
     */
    const derivatives = (parameter) => {
        const [point, d1, d2] = BsplineCurve.evaluateDerivatives(lifted, parameter, 2, {
            adaptorBounds: pcurve.domain,
            clampParameter: false
        })
        return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
    }
    const ends = (reversed ? range.toReversed() : range).map((parameter, index) => ({
        id: index,
        point: value3d(parameter),
        tolerance: 1e-7
    }))
    return {
        id,
        curve: lifted ? { ...pcurve, value: value2d, derivatives } : null,
        pcurve,
        range,
        reversed,
        vertices: vertices ?? ends,
        sharedParameter,
        value2d,
        value3d
    }
}

/**
 * Tests the joint between the last point of one edge and the first point of the next edge.
 * @param {object} first Edge that ends at the joint.
 * @param {object} second Edge that starts at the joint.
 * @param {number} deviation Permitted distance of a crossing from the vertex.
 * @param {number[]} [vertex=[0, 0, 0]] Position of the shared vertex.
 * @returns {boolean} Whether all crossings are proven to lie near the vertex.
 */
function isIsolated(first, second, deviation, vertex = [0, 0, 0]) {
    const end = first.range[first.reversed ? 0 : 1]
    const start = second.range[second.reversed ? 1 : 0]
    return SharedVertexSeparation.isIsolated(first, end, second, start, vertex, deviation)
}

const INCOMING = createEdge(line([-10, 0], [0, 0]))
const CORNER = [
    [0, 0],
    [1, 5],
    [3, 8],
    [10, 10]
]

test('only pairs with a B-spline and a line or another B-spline are tested', () => {
    const types = ['line', 'bspline_curve', 'circle', 'ellipse', undefined]
    const supported = types.flatMap((first) =>
        types
            .filter((second) => SharedVertexSeparation.supports({ pcurve: { type: first } }, { pcurve: { type: second } }))
            .map((second) => [first, second])
    )
    assert.deepEqual(supported, [
        ['line', 'bspline_curve'],
        ['bspline_curve', 'line'],
        ['bspline_curve', 'bspline_curve']
    ])
    assert.equal(SharedVertexSeparation.supports({}, { pcurve: null }), false)
})

test('corners and smooth joints are isolated in every orientation', () => {
    const smooth = [
        [0, 0],
        [4, 0],
        [8, 2],
        [10, 6]
    ]
    const bend = [
        [-9, -4],
        [-6, 0],
        [-2, 0],
        [0, 0]
    ]
    for (const [reason, incoming, outgoing] of [
        ['corner of a line and a curve', line([-10, 0], [0, 0]), spline(CORNER)],
        ['smooth joint of a line and a curve', line([-10, 0], [0, 0]), spline(smooth)],
        [
            'curve that bends back above the line',
            line([-10, 0], [0, 0]),
            spline([
                [0, 0],
                [0, 5],
                [-6, 6],
                [-12, 7]
            ])
        ],
        [
            'curve that bends back below the line',
            line([-10, 0], [0, 0]),
            spline([
                [0, 0],
                [0, -5],
                [-6, -6],
                [-12, -7]
            ])
        ],
        ['corner of two curves', spline(bend), spline(CORNER)],
        ['smooth joint of two curves', spline(bend), spline(smooth)],
        ['rational curves', spline(bend, { weights: [1, 2, 0.5, 3] }), spline(CORNER, { weights: [1, 1.2, 2, 0.4] })],
        ['several knot spans', line([-10, 0], [0, 0], 7), spline(CORNER, { degree: 2, knots: [3, 4, 5], multiplicities: [3, 1, 3] })]
    ]) {
        const forward = [createEdge(incoming), createEdge(outgoing)]
        assert.equal(isIsolated(...forward, 0.01), true, reason)
        // The same wire in the other direction uses both edges from their upper to their lower limits.
        const backward = [createEdge(outgoing, { reversed: true }), createEdge(incoming, { reversed: true })]
        assert.equal(isIsolated(...backward, 0.01), true, reason)
    }
})

test('the test leaves every other joint to the complete intersection', () => {
    const next = createEdge(spline(CORNER))
    const [origin, ...rest] = CORNER
    assert.equal(isIsolated(INCOMING, next, 0.01), true)
    for (const [reason, edge, deviation, vertex] of [
        ['curve that crosses the line again', createEdge(spline([origin, [2, 3], [-4, 3], [-6, -3]]))],
        ['curve that starts back along the line', createEdge(spline([origin, [-4, 0], [-4, 6], [0, 9]]))],
        ['curve that comes close to the line again', createEdge(spline([origin, [1, 5], [4, 0.1], [10, 10]]))],
        [
            'curve with a hook along the line next to the joint',
            createEdge(
                spline([origin, [-1, 1e-9], [0.002, 0.002], [10, 10]], { degree: 1, knots: [0, 1, 2, 1e5], multiplicities: [2, 1, 1, 2] })
            )
        ],
        ['curve with an extreme parameter speed', createEdge(spline(CORNER, { knots: [0, 1e-8] }))],
        ['trimmed curve', createEdge({ ...spline(CORNER), range: [1e-6, 1] })],
        ['curve without a clamped end', createEdge(spline(CORNER, { degree: 2, knots: [0, 0.5, 1], multiplicities: [2, 2, 3] }))],
        ['zero weight', createEdge(spline(CORNER, { weights: [1, 1, 0, 1] }))],
        ['negative weights', createEdge(spline(CORNER, { weights: [-1, -1, -1, -1] }))],
        ['coincident first control points', createEdge(spline([origin, origin, ...rest]))],
        ['invalid control point', createEdge(spline([origin, [1, 5], [NaN, 8], [10, 10]]))],
        ['short edges', next, 2],
        ['closed edge', createEdge(spline([...CORNER, [8, 2], origin]))],
        ['no permitted deviation', next, 0],
        ['invalid deviation', next, NaN],
        ['wide gap', createEdge(spline([[0, 0.008], ...rest]))],
        ['gap along the line', createEdge(spline([[-0.007, 0], ...rest]))],
        ['gap that a heavy first control point does not leave', createEdge(spline([[0, 1e-3], ...rest], { weights: [10, 1, 1, 1] }))],
        ['vertex away from the edges', next, 0.01, [0, 0, 0.02]]
    ]) {
        assert.equal(isIsolated(INCOMING, edge, deviation ?? 0.01, vertex), false, reason)
    }
    // A gap well inside the permitted deviation does not matter.
    assert.equal(isIsolated(INCOMING, createEdge(spline([[0, 1e-3], ...rest])), 0.01), true)
})

test('the permitted deviation is a distance in space, and the gap between the pcurves is one in the plane', () => {
    const [, ...rest] = CORNER
    for (const [stretch, near, far] of [
        [[1, 1], 0.01, 0.2],
        [[50, 50], 0.5, 10]
    ]) {
        const incoming = createEdge(line([-20, 0], [0, 0]), { stretch })
        const outgoing = createEdge(spline([[0, 0.008], ...rest]), { stretch })
        assert.equal(isIsolated(incoming, outgoing, near), false)
        assert.equal(isIsolated(incoming, outgoing, far), true)
        assert.equal(isIsolated(incoming, createEdge(spline(CORNER), { stretch }), near), true)
    }
    // On both edges the joint and the probe have to lie within 0.9 permitted deviations of the vertex.
    const edges = [createEdge(line([-20, 0], [0, 0])), createEdge(spline(CORNER))]
    const joints = [edges[0].range[1], edges[1].range[0]]
    for (const [index, isJoint] of [0, 1].flatMap((edge) => [true, false].map((point) => [edge, point]))) {
        for (const [distance, expected] of [
            [0.85, true],
            [0.95, false]
        ]) {
            const displaced = edges.with(index, {
                ...edges[index],
                value3d: (parameter) => [0, 0, (parameter === joints[index]) === isJoint ? distance : 0]
            })
            assert.equal(isIsolated(...displaced, 1), expected, JSON.stringify({ index, isJoint, distance }))
        }
    }
})

test('a joint that stays open needs no point of the 3D curves', () => {
    /**
     * Creates an edge that must not be evaluated in space.
     * @param {{pcurve: object, range: number[]}} support Pcurve and its trim.
     * @returns {object} Edge whose 3D evaluator fails.
     */
    const createPlanarEdge = (support) => ({
        ...createEdge(support),
        value3d: () => assert.fail('the pcurves already leave the question open')
    })
    const [origin, ...rest] = CORNER
    for (const [first, second] of [
        [line([-10, 0], [0, 0]), spline([origin, [2, 3], [-4, 3], [-6, -3]])],
        [line([-10, 0], [0, 0]), { ...spline(CORNER), range: [1e-6, 1] }],
        [{ ...spline(CORNER), range: [0, 0.5] }, spline(CORNER)],
        [spline([...rest.toReversed(), origin]), spline(CORNER)]
    ]) {
        assert.equal(isIsolated(createPlanarEdge(first), createPlanarEdge(second), 0.01), false)
    }
})

test('a crossing near the vertex is repaired when the edges are not connected or permit less deviation', (t) => {
    // The crossing lies 0.76 vertex tolerances away from the vertex. Together with half the distance of both
    // 3D curves it asks for 1.02 vertex tolerances, but only when the joint needs a repair at all.
    const vertexTolerance = 0.01
    /**
     * Repairs the joint of a line and a curve that cross in the plane but lie on different sides of it in space.
     * @param {number} edgeTolerance Tolerance of both edges.
     * @param {number} gapFactor Permitted UV gap as a multiple of the vertex tolerance.
     * @param {boolean} sharedParameter Whether the pcurve of the line shares the parameters of its 3D curve.
     * @returns {number} Tolerance of the shared vertex after the repair.
     */
    const repairJoint = (edgeTolerance, gapFactor, sharedParameter) => {
        const stretch = [0.01, 0.01]
        const vertices = [
            { id: 1, point: [-10, 0, 0], tolerance: vertexTolerance },
            { id: 2, point: [0, 0, 0], tolerance: vertexTolerance },
            { id: 3, point: [4, 13.7, 0], tolerance: vertexTolerance }
        ]
        const incoming = line([-1000, 0], [0, 0])
        const outgoing = spline([
            [-0.34, -0.02],
            [0, 340],
            [200, 900],
            [400, 1370]
        ])
        const wire = [
            createEdge(incoming, { id: 1, vertices: vertices.slice(0, 2), stretch, lift: -0.68 * vertexTolerance, sharedParameter }),
            createEdge(outgoing, { id: 2, vertices: vertices.slice(1), stretch, lift: 0.68 * vertexTolerance })
        ]
        const edgeToleranceById = new Map([1, 2].map((id) => [id, edgeTolerance]))
        const state = { scale: 1, edgeToleranceById, vertexToleranceById: new Map() }
        AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances(
            [wire],
            { modelPrecision: 1e-7 },
            state,
            (tolerance) => gapFactor * tolerance
        )
        return vertices[1].tolerance
    }
    for (const isTested of [true, false]) {
        if (!isTested) {
            t.mock.method(SharedVertexSeparation, 'supports', () => false)
        }
        assert.equal(repairJoint(vertexTolerance, 100, true), vertexTolerance)
        assert.ok(repairJoint(vertexTolerance, 2, true) > vertexTolerance)
        assert.ok(repairJoint(1e-7, 100, true) > vertexTolerance)
        assert.equal(repairJoint(1e-7, 100, false), vertexTolerance)
    }
})

/**
 * Creates a reproducible source of random numbers.
 * @param {number} seed Positive integer that selects the sequence.
 * @returns {function(number, number): number} Function that returns the next number between its two arguments.
 */
function createRandom(seed) {
    let state = seed
    return (low, high) => {
        state = (state * 48271) % 0x7fffffff
        return low + ((high - low) * state) / 0x7fffffff
    }
}

/**
 * Creates a closed wire of lines and B-splines with random bulges, small hooks at the joints and gaps about as large as the tolerances.
 * @param {number} seed Positive integer that selects the wire.
 * @returns {object[]} Edges with shared vertices.
 */
function createWire(seed) {
    const random = createRandom(seed)
    const count = Math.floor(random(3, 5))
    const stretch = random(0, 1) < 0.4 ? [1, 1] : [10 ** random(-2, 1.5), 10 ** random(-2, 1.5)]
    const corners = Array.from({ length: count }, (_, index) => {
        const angle = ((index + random(-0.3, 0.3)) * 2 * Math.PI) / count
        return [10 * Math.cos(angle), 10 * Math.sin(angle)]
    })
    const vertices = corners.map((corner, id) => ({
        id,
        point: [corner[0] * stretch[0], corner[1] * stretch[1], 0],
        tolerance: 10 ** random(-7, -1)
    }))
    return corners.map((corner, index) => {
        const next = (index + 1) % count
        const gap = random(0, 1) < 0.6 ? 0 : vertices[index].tolerance * 10 ** random(-3, 1.5)
        const lift = random(0, 1) < 0.6 ? 0 : vertices[index].tolerance * random(-1, 1)
        const from = [corner[0] + gap, corner[1]]
        const to = corners[next]
        const reversed = random(0, 1) < 0.5
        const sharedParameter = random(0, 1) < 0.8
        const options = { id: index + 1, reversed, vertices: [vertices[index], vertices[next]], stretch, lift, sharedParameter }
        if (random(0, 1) < 0.35) {
            return createEdge(reversed ? line(to, from, random(-5, 5)) : line(from, to, random(-5, 5)), options)
        }
        const degree = Math.floor(random(2, 4))
        const inner = Math.floor(random(0, 4))
        const length = degree + 1 + inner
        const bulge = random(-1, 1) * [0.02, 0.3, 1.2][Math.floor(random(0, 3))]
        const points = Array.from({ length }, (_, position) => {
            const share = position / (length - 1)
            const side = position % (length - 1) === 0 ? 0 : bulge * random(0.2, 1)
            return [
                from[0] + share * (to[0] - from[0]) - side * (to[1] - from[1]),
                from[1] + share * (to[1] - from[1]) + side * (to[0] - from[0])
            ]
        })
        if (random(0, 1) < 0.3) {
            // A second control point close to the joint makes the curve start in any direction.
            const size = 10 ** random(-3, 0)
            points[1] = [from[0] + size * random(-1, 1), from[1] + size * random(-1, 1)]
        }
        const start = random(-2, 2)
        const spans = Array.from({ length: inner + 1 }, () => random(0.1, 1))
        const knots = [start]
        for (const span of spans) {
            knots.push(knots.at(-1) + span)
        }
        const multiplicities = [degree + 1, ...Array(inner).fill(1), degree + 1]
        const weights = random(0, 1) < 0.3 ? points.map(() => random(0.3, 3)) : undefined
        return createEdge(spline(reversed ? points.toReversed() : points, { degree, knots, multiplicities, weights }), options)
    })
}

/**
 * Repairs one wire and collects everything the repair changes.
 * @param {number} seed Seed of the wire.
 * @returns {object} Repaired bounds and all tolerances.
 */
function repair(seed) {
    const wire = createWire(seed)
    const state = { scale: 1, edgeToleranceById: new Map([[1, 1e-3]]), vertexToleranceById: new Map(), replacedVertexIds: new Set() }
    const changed = AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances([wire], { modelPrecision: 1e-5 }, state)
    return { changed, ...state, tolerances: wire.map((edge) => edge.vertices[0].tolerance) }
}

test('the wire repair changes the same tolerances with and without the test', (t) => {
    const seeds = Array.from({ length: 700 }, (_, index) => 1000 + 77 * index)
    const isolated = t.mock.method(SharedVertexSeparation, 'isIsolated')
    const actual = seeds.map(repair)
    const answers = isolated.mock.calls.map((call) => call.result)
    isolated.mock.resetCalls()
    t.mock.method(SharedVertexSeparation, 'supports', () => false)
    const expected = seeds.map(repair)
    assert.equal(isolated.mock.callCount(), 0)
    for (const [index, seed] of seeds.entries()) {
        assert.deepEqual(actual[index], expected[index], `wire ${seed}`)
    }
    // Both answers and also repaired wires are frequent enough to compare them.
    assert.ok(answers.filter(Boolean).length > 400, `${answers.filter(Boolean).length} of ${answers.length} joints are isolated`)
    assert.ok(answers.filter((answer) => !answer).length > 400)
    assert.ok(expected.filter((result) => result.changed.size > 0).length > 100)
})
