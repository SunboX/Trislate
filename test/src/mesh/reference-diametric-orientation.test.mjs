import assert from 'node:assert/strict'
import test from 'node:test'
import { linkCurveEntities } from '../helpers/curve-entities.mjs'
import { samplePlanarBoundWire } from '../helpers/planar-wire-samples.mjs'

const surface = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
const settings = { linearDeflection: 0.05, angularDeflection: 0.5, edgeOwnerSurfaceTypes: new Map([[1, new Set(['plane', 'sphere'])]]) }

/**
 * Samples a half-circle that is closed by a configurable number of line edges.
 *
 * @param {boolean} followsCircle Whether the arc occurrence follows the counterclockwise circle parameter.
 * @param {number} lineCount Number of line edges, at least three.
 * @returns {number[][]} Arc polygon from [1, 0, 0] to [-1, 0, 0].
 */
function sampleArc(followsCircle, lineCount) {
    // The lines stay outside the unit circle on the side that the arc does not use.
    const side = followsCircle ? -2 : 2
    const points = [
        [-1, 0, 0],
        [-1, side, 0]
    ]
    for (let index = 1; index <= lineCount - 2; index += 1) {
        points.push([-1 + (2 * index) / (lineCount - 2), side, 0])
    }
    points.push([1, 0, 0])
    const spans = points.slice(0, -1).map((start, index) => ({ start, end: points[index + 1] }))
    const [circle, ...lines] = linkCurveEntities([
        { type: 'circle', origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1], radius: 1 },
        ...spans.map(({ start, end }) => {
            const length = Math.hypot(...end.map((value, axis) => value - start[axis]))
            return { type: 'line', origin: start, direction: end.map((value, axis) => (value - start[axis]) / length) }
        })
    ])
    const arc = { id: 1, curveType: 'CIRCLE', curve: circle, start: [1, 0, 0], end: [-1, 0, 0], curveMatchesEdgeOrientation: followsCircle }
    const edges = [
        arc,
        ...spans.map((span, index) => ({
            id: index + 2,
            curveType: 'LINE',
            curve: lines[index],
            curveMatchesEdgeOrientation: true,
            ...span
        }))
    ]
    const bound = { type: 'outer', sameSense: followsCircle, edges }
    const samples = samplePlanarBoundWire({ bounds: [bound], sameSense: true }, bound, surface, settings)
    const chain = samples.edgeSampleChains.find((candidate) => candidate.length > 2).map((sample) => sample.position)
    return chain[0][0] > 0 ? chain : chain.toReversed()
}

test('a diametric arc takes its half from the stored edge orientation for any number of neighboring lines', () => {
    for (const lineCount of [3, 4, 5, 8]) {
        for (const followsCircle of [false, true]) {
            const interior = sampleArc(followsCircle, lineCount).slice(1, -1)
            assert.ok(interior.length > 0)
            assert.ok(interior.every((point) => (followsCircle ? point[1] > 0 : point[1] < 0)))
        }
    }
})

test('circle discretization does not change with unrelated wire edge counts', () => {
    for (const followsCircle of [false, true]) {
        const polygons = [3, 4, 5, 8].map((lineCount) => sampleArc(followsCircle, lineCount))
        assert.ok(polygons[0].length > 2)
        for (const polygon of polygons) {
            assert.deepEqual(polygon, polygons[0])
        }
    }
})
