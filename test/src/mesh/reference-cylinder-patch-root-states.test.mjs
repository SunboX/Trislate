import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildClassifierWire, classifyAllWireRoots } from '../../../src/brep/cylinders/patch-roots.mjs'
import { createPlanarWireClassifier } from '../../../src/brep/planar/wires/wire-classifier.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {},
    printErr: () => {}
})

/**
 * Builds a simple CCW or CW ring without duplicating its closure vertex.
 * @param {number} x Minimum U.
 * @param {number} y Minimum V.
 * @param {number} w Width.
 * @param {number} h Height.
 * @param {boolean} [clockwise=false] Whether the wire has material on its exterior.
 * @returns {number[][]} Ordered polygon vertices.
 */
function rectangle(x, y, w, h, clockwise = false) {
    const vertices = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    return clockwise ? [vertices[0], ...vertices.slice(1).reverse()] : vertices
}

/**
 * Builds the same line ranges, wire identities and endpoint tolerances as the reference planar polygon.
 * @param {number[][]} points U,V polygon vertices in traversal order.
 * @returns {object[]} Cylindrical composition chain representations evaluated on a finite UV patch.
 */
function lineWire(points) {
    return points.map(([u, v], index) => {
        const nextIndex = (index + 1) % points.length
        const du = points[nextIndex][0] - u
        const dv = points[nextIndex][1] - v
        const length = Math.hypot(du, dv)
        return {
            physical: { endpoints: [{ tolerance: 1e-7 }, { tolerance: 1e-7 }] },
            pcurve: { type: 'line', origin: [u, v, 0], direction: [du / length, dv / length, 0] },
            domain: [0, length],
            reversed: false,
            samples: [{ computedVertexId: index + 1 }, { computedVertexId: nextIndex + 1 }]
        }
    })
}

/**
 * Traces UV face classifier on supplied planar UV polygons through the reference STEP bridge.
 * @param {number[][][]} rings Ordered wire points on the XY plane.
 * @returns {Promise<object[]>} Reference faces with their ordered wires and midpoint classifications.
 */
async function traceWires(rings) {
    const points = []
    const loops = rings.map((ring) => ring.map((point) => points.push([...point, 0]) - 1))
    const { bytes, faceId } = createPlanarWireFixture(points, loops)
    const result = (await reference).TraceStepTopology(bytes, { faceIds: [faceId], traceClassification: true })
    assert.ok(result.success)
    return result.faces
}

/**
 * Checks default and private state retention against the same ordered reference dispatch.
 * @param {number[][][]} rings UV loops, starting at the first reference edge.
 * @param {number[][]} expected Wire indexes for each outer boundary followed by its holes.
 * @returns {void}
 */
function checkDispatch(rings, expected) {
    const groups = rings.map(lineWire)
    assert.deepEqual(classifyAllWireRoots(groups), expected)
    assert.deepEqual(classifyAllWireRoots(groups, true), expected)
}

test('disjoint roots consume only their own holes, including holes visited before their root', async () => {
    const rings = [
        rectangle(18, 3, 2, 3), rectangle(1, 1, 2, 2, true), rectangle(0, 0, 8, 8),
        rectangle(16, 0, 8, 8, true), rectangle(4, 4, 2, 2, true)
    ]
    const wires = rings.map((ring) => buildClassifierWire(lineWire(ring)))
    const midpoints = wires.map((wire) => wire.map((edge) => edge.value2d((edge.range[0] + edge.range[1]) / 2)))
    const faces = await traceWires(rings)
    const expected = faces.map((face) => face.wires.map((wire, index) => {
        // Topology repair can reverse a wire. Its first physical edge midpoint still identifies the input loop.
        const [u, v] = wire.classification.wireMidpoints[index][0].point
        const source = midpoints.findIndex((points) => points.some(([x, y]) => x === u && y === v))
        assert.notEqual(source, -1)
        return source
    }))
    assert.deepEqual(expected, [[2, 1, 4], [3, 0]])
    checkDispatch(rings, expected)
})

test('a tangent root uses the original ON midpoint again after another vertex resolves containment', async () => {
    const tangent = rectangle(2, 0, 2, 3)
    const root = rectangle(0, 0, 8, 8)
    const reversed = rectangle(0, 0, 8, 8, true)
    const [face] = await traceWires([root, tangent])
    const againstRoot = face.wires[0].classification
    assert.equal(againstRoot.infiniteState, 1)
    assert.ok(againstRoot.wireMidpoints[1].some(({ point: [u, v], state }) => u === 3 && v === 0 && state === 2))
    const points = [[3, 0], tangent[1], tangent[2]]
    for (const [ring, infinity, resolved] of [[root, 1, 0], [reversed, 0, 1]]) {
        const classifier = createPlanarWireClassifier(buildClassifierWire(lineWire(ring)))
        assert.equal(classifier.infiniteState, infinity)
        assert.deepEqual(points.map((point) => classifier.classify(point)), [2, 2, resolved])
    }
    // Patch face construction rechecks the original midpoint, and a reversed root accepts only OUT.
    checkDispatch([root, tangent], [[0, 1]])
    checkDispatch([reversed, tangent], [[0], [1]])
})

test('an inner wire first contained by a hole is reclassified on the enclosing root', () => {
    const hole = rectangle(1, 1, 6, 6, true)
    const island = rectangle(2, 2, 2, 2)
    const outer = rectangle(0, 0, 8, 8)
    checkDispatch([hole, island, outer], [[2, 0, 1]])
})
