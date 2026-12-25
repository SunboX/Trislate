import assert from 'node:assert/strict'
import test from 'node:test'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'

const RADIUS = 2

/**
 * Transfers a part of a ball between its equator and a corner next to the pole. The first edge leads from the equator to this corner along a
 * meridian, and passes the pole if the corner lies behind it.
 * @param {number} along Distance of the corner behind the pole, measured on the meridian.
 * @param {number} across Distance of the corner beside the meridian. It is the tolerance of the corner, because no other curve misses it.
 * @returns {{corner: number[], edges: object[]}} Place of the corner, and the parts of the first edge.
 */
function transferEdgeToPole(along, across) {
    const file = new GeneratedStepFaces()
    const [start, end] = [
        [RADIUS, 0, 0],
        [0, RADIUS, 0]
    ]
    const [x, z] = [-RADIUS * Math.sin(along / RADIUS), RADIUS * Math.cos(along / RADIUS)]
    const corner = [x, across, z]
    /** @type {(normal: number[], reference: number[]) => string} Writes a circle around the center of the ball. */
    const greatCircle = (normal, reference) => file.add(`CIRCLE('',${file.placement([0, 0, 0], normal, reference)},${RADIUS}.)`)
    file.face(file.add(`SPHERICAL_SURFACE('',${file.placement()},${RADIUS}.)`), [
        [
            file.arc([0, 0, 0], RADIUS, start, end),
            file.edge(greatCircle([z / RADIUS, 0, -x / RADIUS], [0, 1, 0]), end, corner),
            ...GeneratedStepFaces.reverse([file.edge(greatCircle([0, -1, 0], [1, 0, 0]), start, corner)])
        ]
    ])
    const [{ face }] = transferFaces(file.bytes())
    // The other two edges have the end at Y = 2.
    return { corner, edges: face.bounds[0].edges.filter((edge) => [edge.start, edge.end].every(([, y]) => Math.abs(y) < 1)) }
}

/**
 * Counts the ends of edges in a place.
 * @param {object[]} edges Edges.
 * @param {number[]} place Place.
 * @param {number} tolerance Largest distance.
 * @returns {number} Number of ends.
 */
function countEnds(edges, place, tolerance) {
    const ends = edges.flatMap(({ start, end }) => [start, end])
    return ends.filter((end) => Math.hypot(...end.map((value, axis) => value - place[axis])) <= tolerance).length
}

test('an edge across the pole of a ball is divided there', () => {
    // The rest behind the pole can be short, as long as it is longer than the tolerance of its corner.
    for (const [along, across] of [
        [0.5, 0],
        [1e-3, 0],
        [5e-6, 0],
        [5e-6, 5e-7]
    ]) {
        const { corner, edges } = transferEdgeToPole(along, across)
        assert.equal(edges.length, 2, `${along}, ${across}`)
        assert.equal(countEnds(edges, [0, 0, RADIUS], 1e-12), 2)
        assert.equal(countEnds(edges, corner, 0), 1)
    }
})

test('an edge ends at the pole when its corner means the pole', () => {
    // The corner and the pole are the same place if the tolerance of the corner reaches the pole.
    for (const [along, across] of [
        [0, 0],
        [0, 5e-6],
        [5e-7, 5e-6],
        [-5e-7, 5e-6],
        [1e-5, 1e-4]
    ]) {
        const { corner, edges } = transferEdgeToPole(along, across)
        assert.equal(edges.length, 1, `${along}, ${across}`)
        // The other faces still have the corner of the file.
        assert.equal(countEnds(edges, corner, 0), 1)
    }
})
