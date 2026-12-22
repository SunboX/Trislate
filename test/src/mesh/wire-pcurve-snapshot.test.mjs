import assert from 'node:assert/strict'
import test from 'node:test'
import { WirePcurveSnapshot } from '../../../src/mesh/sampler/pcurves/wire-pcurve-snapshot.mjs'
import { createExactDataKey } from '../../../src/runtime/exact-data-key.mjs'

/**
 * Builds a wire with one line and one rational spline pcurve.
 * @returns {{edges: object[], chains: object[][]}} Independent inputs, safe to edit.
 */
function createWire() {
    return {
        edges: [
            { id: 11, startVertexId: 1, endVertexId: 2, start: [0, 0, 0], end: [1.5, 0, 0] },
            { id: 12, startVertexId: 2, endVertexId: 1, start: [1.5, 0, 0], end: [0, 0, 0] }
        ],
        chains: [
            [{ parameter: 0, pcurve: { type: 'line', origin: [0.5, 2], direction: [1, 0] } }, { parameter: 1.5 }],
            [
                {
                    parameter: 2,
                    pcurve: {
                        type: 'bspline_curve',
                        degree: 2,
                        periodic: false,
                        weights: null,
                        controlPoints: [
                            [0.25, 1],
                            [0.5, 2.5],
                            [1, 3]
                        ],
                        knotVector: [0, 0, 0, 1, 1, 1],
                        domain: [0, 1],
                        seeds: [null, { uv: [0.125, 4], distance: 1e-9 }]
                    }
                },
                { parameter: 3 }
            ]
        ]
    }
}

/**
 * Encodes the same inputs as text, as an independent definition of equality.
 * @param {{edges: object[], chains: object[][]}} wire Wire inputs.
 * @returns {string|null} Exact key, or null for data that is not plain.
 */
function referenceKey(wire) {
    return createExactDataKey(
        wire.edges.map((edge, index) => [
            edge.id,
            edge.startVertexId,
            edge.endVertexId,
            edge.start,
            edge.end,
            wire.chains[index]?.[0]?.parameter,
            wire.chains[index]?.at(-1)?.parameter,
            wire.chains[index]?.[0]?.pcurve
        ])
    )
}

/** @type {[string, function({edges: object[], chains: object[][]}): void][]} */
const edits = [
    ['nothing', () => {}],
    ['a coordinate by one unit in the last place', (wire) => (wire.chains[1][0].pcurve.controlPoints[1][0] = 0.5 + Number.EPSILON / 2)],
    ['the sign of a zero in a row', (wire) => (wire.chains[0][0].pcurve.direction[1] = -0)],
    ['the sign of a zero in a scalar', (wire) => (wire.chains[0][0].parameter = -0)],
    ['a number to NaN', (wire) => (wire.chains[1][0].pcurve.domain[1] = NaN)],
    ['a number to null inside a row', (wire) => (wire.chains[1][0].pcurve.domain[1] = null)],
    ['a number to its text', (wire) => (wire.chains[1][0].pcurve.domain[1] = '1')],
    ['a missing slot', (wire) => delete wire.chains[1][0].pcurve.domain[1]],
    ['an undefined slot', (wire) => (wire.chains[1][0].pcurve.domain[1] = undefined)],
    ['the length of a row', (wire) => wire.chains[1][0].pcurve.knotVector.push(1)],
    ['an empty row', (wire) => (wire.chains[1][0].pcurve.knotVector = [])],
    ['numbers moved between adjacent rows', (wire) => (wire.chains[1][0].pcurve.controlPoints = [[0.25, 1, 0.5], [2.5], [1, 3]])],
    ['null to undefined', (wire) => (wire.chains[1][0].pcurve.weights = undefined)],
    ['a removed property', (wire) => delete wire.chains[1][0].pcurve.weights],
    ['an added property', (wire) => (wire.chains[0][0].pcurve.extra = 1)],
    ['a renamed property', (wire) => (wire.chains[0][0].pcurve = { type: 'line', source: [0.5, 2], direction: [1, 0] })],
    ['the property order', (wire) => (wire.chains[0][0].pcurve = { origin: [0.5, 2], type: 'line', direction: [1, 0] })],
    ['a vertex identity', (wire) => (wire.edges[1].endVertexId = 3)],
    ['a missing chain', (wire) => wire.chains.pop()],
    ['one edge less', (wire) => wire.edges.pop()],
    ['a nested record value', (wire) => (wire.chains[1][0].pcurve.seeds[1].distance = 2e-9)],
    ['a class instance', (wire) => (wire.chains[0][0].pcurve.origin = new Float64Array([0.5, 2]))],
    ['a symbol property', (wire) => (wire.chains[0][0].pcurve[Symbol('state')] = 1)],
    ['a function', (wire) => (wire.chains[0][0].pcurve.evaluate = () => 0)],
    ['a cycle', (wire) => (wire.chains[0][0].pcurve.self = wire.chains[0][0].pcurve)]
]

test('a wire snapshot matches exactly when the complete text encodings agree', () => {
    for (const [first, editFirst] of edits) {
        const stored = createWire()
        editFirst(stored)
        const storedKey = referenceKey(stored)
        const snapshot = WirePcurveSnapshot.capture(stored.edges, stored.chains)
        assert.equal(snapshot === null, storedKey === null, `capture after ${first}`)
        for (const [second, editSecond] of edits) {
            const current = createWire()
            editSecond(current)
            const expected = storedKey !== null && storedKey === referenceKey(current)
            assert.equal(WirePcurveSnapshot.matches(snapshot, current.edges, current.chains), expected, `${first} against ${second}`)
        }
    }
})

test('a wire snapshot runs no accessor and keeps no caller data', () => {
    const wire = createWire()
    let reads = 0
    Object.defineProperty(wire.chains[0][0].pcurve, 'lazy', {
        enumerable: true,
        /**
         * Counts calls.
         * @returns {number} Number of calls so far.
         */
        get() {
            reads += 1
            return reads
        }
    })
    assert.equal(WirePcurveSnapshot.capture(wire.edges, wire.chains), null)
    assert.equal(reads, 0)

    const edited = createWire()
    const snapshot = WirePcurveSnapshot.capture(edited.edges, edited.chains)
    edited.chains[1][0].pcurve.controlPoints[0][0] = 9
    assert.equal(WirePcurveSnapshot.matches(snapshot, edited.edges, edited.chains), false)
    const fresh = createWire()
    assert.equal(WirePcurveSnapshot.matches(snapshot, fresh.edges, fresh.chains), true)
    assert.equal(WirePcurveSnapshot.matches(structuredClone(snapshot), fresh.edges, fresh.chains), true)
    assert.equal(WirePcurveSnapshot.matches(null, fresh.edges, fresh.chains), false)
})
