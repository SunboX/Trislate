import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyCurvedFace } from '../../../src/brep/topology/faces/face-classifiers.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

const [INSIDE, OUTSIDE] = [0, 1]

/**
 * Writes one arc of a wavy ring as a cubic Bézier curve in the parameter plane.
 * @param {(angle: number) => number} radius Distance from the center at each angle.
 * @param {number} first Angle at the start.
 * @param {number} last Angle at the end.
 * @returns {{pcurve: object, range: number[], reversed: boolean}} Edge as the classifier receives it.
 */
function writeArc(radius, first, last) {
    /**
     * Evaluates the ring.
     * @param {number} angle Angle.
     * @returns {number[]} Point. Parameter curves have a third coordinate without a meaning.
     */
    const at = (angle) => [radius(angle) * Math.cos(angle), radius(angle) * Math.sin(angle), 0]
    /**
     * Estimates the derivative of the ring.
     * @param {number} angle Angle.
     * @returns {number[]} Vector.
     */
    const slope = (angle) => at(angle + 1e-4).map((value, axis) => (value - at(angle - 1e-4)[axis]) / 2e-4)
    const [start, end, startSlope, endSlope] = [at(first), at(last), slope(first), slope(last)]
    const third = (last - first) / 3
    return {
        pcurve: {
            type: 'bspline_curve',
            degree: 3,
            knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
            controlPoints: [
                start,
                start.map((value, axis) => value + third * startSlope[axis]),
                end.map((value, axis) => value - third * endSlope[axis]),
                end
            ]
        },
        range: [0, 1],
        reversed: false
    }
}

/**
 * Writes a closed outline around the origin.
 * @param {number} count Number of edges.
 * @param {() => number} random Source of numbers between 0 and 1.
 * @returns {object[]} Edges in counterclockwise order.
 */
function writeRing(count, random) {
    const phases = [random(), random()].map((value) => 2 * Math.PI * value)
    /**
     * Evaluates the outline.
     * @param {number} angle Angle.
     * @returns {number} Distance from the center.
     */
    const radius = (angle) => 3 + 0.6 * Math.sin(3 * angle + phases[0]) + 0.3 * Math.sin(5 * angle + phases[1])
    return Array.from({ length: count }, (_, index) => writeArc(radius, (2 * Math.PI * index) / count, (2 * Math.PI * (index + 1)) / count))
}

/**
 * Measures how often an outline winds around a point.
 * @param {object[]} edges Edges.
 * @param {number[]} point Point beside the outline.
 * @returns {{turns: number, distance: number}} Number of turns, and the distance from the outline.
 */
function windAround(edges, [x, y]) {
    const samples = edges.flatMap(({ pcurve }) =>
        Array.from({ length: 64 }, (_, index) => BsplineCurve.evaluateLocalDerivatives(pcurve, index / 64, 1)[0])
    )
    let angle = 0
    let distance = Infinity
    for (const [index, first] of samples.entries()) {
        const last = samples[(index + 1) % samples.length]
        const [a, b] = [first, last].map((sample) => [sample[0] - x, sample[1] - y])
        angle += Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])
        distance = Math.min(distance, Math.hypot(...a))
    }
    return { turns: Math.round(angle / (2 * Math.PI)), distance }
}

test('a point is inside of a curved outline when the outline winds around it', () => {
    const random = createRandom(11)
    for (const count of [3, 8, 24, 60]) {
        const edges = writeRing(count, random)
        for (let round = 0; round < 60; round += 1) {
            const point = [8 * random() - 4, 8 * random() - 4]
            const { turns, distance } = windAround(edges, point)
            if (distance > 0.02) {
                assert.equal(classifyCurvedFace(point, edges), turns === 1 ? INSIDE : OUTSIDE, `${count} edges, ${point}`)
            }
        }
    }
})

test('an edge that stops makes the state of a point unknown, wherever the edge runs', () => {
    const edges = writeRing(12, createRandom(5))
    const point = [0.4, -0.3]
    assert.equal(classifyCurvedFace(point, edges), INSIDE)
    for (const [index, edge] of edges.entries()) {
        const { controlPoints } = edge.pcurve
        const [start, , , end] = controlPoints
        // The curve reaches its end with the derivative zero.
        const stopping = { ...edge, pcurve: { ...edge.pcurve, controlPoints: [start, controlPoints[1], end, end] } }
        assert.equal(classifyCurvedFace(point, edges.with(index, stopping)), null, `edge ${index}`)
    }
})

test('only the edges that reach the line through a point are searched', (t) => {
    const random = createRandom(23)
    const edges = writeRing(120, random)
    const evaluations = t.mock.method(BsplineCurve, 'evaluateDerivatives')
    for (let round = 0; round < 20; round += 1) {
        const point = [3 * random() - 1.5, 3 * random() - 1.5]
        evaluations.mock.resetCalls()
        assert.equal(classifyCurvedFace(point, edges), INSIDE)
        const searched = new Set(evaluations.mock.calls.map(({ arguments: [curve] }) => curve))
        // The line crosses the outline twice, and only the control points of the arcs beside a crossing can lie on both sides.
        assert.ok(searched.size >= 1 && searched.size <= 6, `${searched.size} edges at ${point}`)
    }
})
