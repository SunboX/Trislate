import assert from 'node:assert/strict'
import test from 'node:test'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PlanarAnalyticPcurve } from '../../../src/brep/planar/geometry/analytic-pcurve.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

// Code-owned planar faces whose wires cross, so planar topology runs the nonadjacent wire cuts
// (one self-crossing wire) and the analytic wire-intersection repair (two crossing wires).
const CROSSING_CIRCLE = { type: 'circle', center: [10, 5, 0], radius: 1 }
const FIXTURES = {
    crossingLoops: {
        points: [
            [0, 0, 0],
            [10, 0, 0],
            [10, 10, 0],
            [0, 10, 0],
            [8, 4, 0],
            [12, 4, 0],
            [12, 6, 0],
            [8, 6, 0]
        ],
        loops: [
            [0, 1, 2, 3],
            [4, 7, 6, 5]
        ],
        options: {}
    },
    selfCrossingWire: {
        points: [
            [0, 0, 0],
            [10, 0, 0],
            [0, 10, 0],
            [10, 10, 0]
        ],
        loops: [[0, 1, 2, 3]],
        options: {}
    },
    crossingCircle: {
        points: [
            [0, 0, 0],
            [10, 0, 0],
            [10, 10, 0],
            [0, 10, 0],
            [9, 5, 0],
            [11, 5, 0]
        ],
        loops: [
            [0, 1, 2, 3],
            [4, 5]
        ],
        options: { edgeCurves: [null, null, null, null, CROSSING_CIRCLE, CROSSING_CIRCLE] }
    }
}

/**
 * Links a fresh STEP document for one fixture and returns its single shape representation.
 * @param {keyof typeof FIXTURES} name Fixture key.
 * @returns {{document: object, representation: object}} Linked document and the root representation.
 */
function linkFixture(name) {
    const { points, loops, options } = FIXTURES[name]
    const { bytes } = createPlanarWireFixture(points, loops, options)
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    return { document, representation: SemanticDocumentBuilder.build(document).roots[0].representation }
}

/**
 * Reduces transferred faces to their wire topology: edge identities, vertex identities, rounded
 * endpoints and source curve kinds in published order.
 * @param {object[]} faces Faces returned by `PlanarTopology.build`.
 * @returns {{groups: number[][]|null, bounds: Array<Array<{id: number, vertices: number[], start: number[], end: number[], curve: string}>>}[]} Projection.
 */
function wireTopology(faces) {
    return faces.map((face) => ({
        groups: face.planarWireGroups ?? null,
        bounds: face.bounds.map((bound) =>
            bound.edges.map((edge) => ({
                id: edge.id,
                vertices: [edge.startVertexId, edge.endVertexId],
                start: edge.start.map((value) => Number(value.toFixed(9))),
                end: edge.end.map((value) => Number(value.toFixed(9))),
                curve: edge.curve.name
            }))
        )
    }))
}

/**
 * Lists the rounded XY endpoints of every edge in one bound.
 * @param {Array<{start: number[], end: number[]}>} bound Projected bound from `wireTopology`.
 * @returns {number[][][]} `[[startX, startY], [endX, endY]]` per edge.
 */
function endpoints(bound) {
    return bound.map((edge) => [edge.start.slice(0, 2), edge.end.slice(0, 2)])
}

test('planar topology transfers identically with and without prebuilt document inputs', () => {
    for (const name of Object.keys(FIXTURES)) {
        for (const stage of [{ fixPlanarIntersections: false }, {}]) {
            const plain = linkFixture(name)
            const expected = wireTopology(PlanarTopology.build(plain.document, plain.representation, { ...stage }).faces)
            const indexed = linkFixture(name)
            const inputs = PlanarTopology.createDocumentInputs(indexed.document)
            const options = { ...stage, topologyDocumentInputs: inputs }
            const keys = Object.keys(options)
            assert.deepEqual(wireTopology(PlanarTopology.build(indexed.document, indexed.representation, options).faces), expected, name)
            // The caller's options keep the private document index; only the internal copy drops it.
            assert.deepEqual(Object.keys(options), keys)
            assert.equal(options.topologyDocumentInputs, inputs)
        }
    }
})

test('two crossing line wires share split vertices at both crossings', () => {
    const { document, representation } = linkFixture('crossingLoops')
    const [face, ...rest] = wireTopology(PlanarTopology.build(document, representation).faces)
    assert.equal(rest.length, 0)
    const [outer, inner] = face.bounds
    assert.deepEqual(endpoints(outer), [
        [
            [0, 0],
            [10, 0]
        ],
        [
            [10, 0],
            [10, 4]
        ],
        [
            [10, 4],
            [10, 6]
        ],
        [
            [10, 6],
            [10, 10]
        ],
        [
            [10, 10],
            [0, 10]
        ],
        [
            [0, 10],
            [0, 0]
        ]
    ])
    assert.deepEqual(endpoints(inner), [
        [
            [8, 4],
            [8, 6]
        ],
        [
            [8, 6],
            [10, 6]
        ],
        [
            [10, 6],
            [12, 6]
        ],
        [
            [12, 6],
            [12, 4]
        ],
        [
            [12, 4],
            [10, 4]
        ],
        [
            [10, 4],
            [8, 4]
        ]
    ])
    // Both wires reference one healed vertex per crossing.
    assert.equal(outer[1].vertices[1], inner[4].vertices[1])
    assert.equal(outer[2].vertices[1], inner[1].vertices[1])
    assert.ok(outer.every((edge) => edge.curve === 'LINE') && inner.every((edge) => edge.curve === 'LINE'))
})

test('a self-crossing line wire is cut into two triangles at the crossing', () => {
    const { document, representation } = linkFixture('selfCrossingWire')
    const faces = wireTopology(PlanarTopology.build(document, representation).faces)
    assert.equal(faces.length, 2)
    assert.deepEqual(
        faces.map((face) => face.groups),
        [
            [[0], [1]],
            [[0], [1]]
        ]
    )
    assert.deepEqual(endpoints(faces[0].bounds[0]), [
        [
            [10, 0],
            [5, 5]
        ],
        [
            [5, 5],
            [0, 0]
        ],
        [
            [0, 0],
            [10, 0]
        ]
    ])
    assert.deepEqual(endpoints(faces[1].bounds[0]), [
        [
            [5, 5],
            [10, 10]
        ],
        [
            [10, 10],
            [0, 10]
        ],
        [
            [0, 10],
            [5, 5]
        ]
    ])
    const crossing = faces[0].bounds[0][0].vertices[1]
    assert.equal(faces[0].bounds[0][1].vertices[0], crossing)
    assert.equal(faces[1].bounds[0][0].vertices[0], crossing)
    assert.equal(faces[1].bounds[0][2].vertices[1], crossing)
})

test('a circle wire crossing the outer wire is split into four arcs', () => {
    const { document, representation } = linkFixture('crossingCircle')
    const [face] = wireTopology(PlanarTopology.build(document, representation).faces)
    const [outer, circle] = face.bounds
    assert.equal(outer.length, 6)
    assert.deepEqual(endpoints(circle), [
        [
            [9, 5],
            [10, 6]
        ],
        [
            [10, 6],
            [11, 5]
        ],
        [
            [11, 5],
            [10, 4]
        ],
        [
            [10, 4],
            [9, 5]
        ]
    ])
    assert.ok(circle.every((edge) => edge.curve === 'CIRCLE'))
    assert.equal(outer[1].vertices[1], circle[3].vertices[0])
    assert.equal(outer[2].vertices[1], circle[0].vertices[1])
})

test('conic pcurve evaluateUv returns fresh arrays equal to its in-place writer', () => {
    const plane = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    for (const curve of [
        { type: 'circle', origin: [10, 5, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 1 },
        { type: 'ellipse', origin: [-3, 2, 4], xAxis: [0, 1, 0], yAxis: [-1, 0, 0], zAxis: [0, 0, 1], majorRadius: 5, minorRadius: 2 }
    ]) {
        const pcurve = PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(curve, plane, { lengthUnitScale: 1 })
        const writer = PlanarAnalyticPcurve.uvInto(pcurve.evaluateUv)
        assert.equal(typeof writer, 'function', curve.type)
        const stations = new Float64Array(2)
        const previous = []
        for (const parameter of [0, 0.25, Math.PI / 2, 2, Math.PI, 4.5, 2 * Math.PI, -1e-12]) {
            const uv = pcurve.evaluateUv(parameter)
            writer(parameter, stations, 0)
            assert.ok(Array.isArray(uv))
            assert.equal(uv.length, 2)
            assert.ok(Object.is(uv[0], stations[0]) && Object.is(uv[1], stations[1]), `${curve.type} at ${parameter}`)
            previous.push([uv, uv.slice()])
        }
        // A returned value is never shared with, or rewritten by, a later evaluation.
        for (const [uv, copy] of previous) {
            assert.deepEqual(uv, copy)
        }
        assert.equal(new Set(previous.map(([uv]) => uv)).size, previous.length)
    }
})
