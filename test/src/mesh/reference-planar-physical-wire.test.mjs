import assert from 'node:assert/strict'
import test from 'node:test'

import { buildPhysicalPlanarWire } from '../../../src/mesh/sampler/planar/loops/physical-wire.mjs'

/** Emits a minimal linked analytic curve for the code-owned wire. */
function circleEntity(radius) {
    /** Emits a linked STEP value. */
    const entity = (name, linkedArgs) => ({ name, linkedArgs })
    return entity('CIRCLE', [
        '',
        entity('AXIS2_PLACEMENT_3D', [
            '',
            entity('CARTESIAN_POINT', ['', [0, 0, 0]]),
            entity('DIRECTION', ['', [0, 0, 1]]),
            entity('DIRECTION', ['', [1, 0, 0]])
        ]),
        radius
    ])
}

/** Builds an annular sector whose outer arc consists of two physical seam replacements. */
function sectorWire(angle, radius, rotation) {
    /** Evaluates a code-owned retained pcurve sample. */
    const sample = (r, parameter) => ({
        parameter,
        position: [r * Math.cos(parameter + rotation), r * Math.sin(parameter + rotation), 0],
        uv: [r * Math.cos(parameter + rotation), r * Math.sin(parameter + rotation)]
    })
    const turn = Math.PI * 2
    const low = turn - angle
    const high = turn + angle
    const inner = [low, (low + high) / 2, high].map((p) => sample(radius * 0.6, p))
    const outer = [0, angle / 2, angle, low, (low + turn) / 2, turn].map((p) => sample(radius, p))
    const line = (a, b) => [
        { parameter: 0, position: a.position, uv: a.uv },
        { parameter: 1, position: b.position, uv: b.uv }
    ]
    const edges = [
        { id: 1, curveMatchesEdgeOrientation: true, startVertexId: 10, endVertexId: 11, curve: circleEntity(radius * 0.6) },
        { id: 2, curveMatchesEdgeOrientation: true, startVertexId: 11, endVertexId: 12 },
        { id: 3, curveMatchesEdgeOrientation: false, startVertexId: 12, endVertexId: 13, curve: circleEntity(radius) },
        { id: 4, curveMatchesEdgeOrientation: true, startVertexId: 13, endVertexId: 10 }
    ]
    // Source vertices use the curve frame; UV samples use the independently rotated plane frame.
    edges[0].start = [radius * 0.6 * Math.cos(low), radius * 0.6 * Math.sin(low), 0]
    edges[0].end = [radius * 0.6 * Math.cos(high), radius * 0.6 * Math.sin(high), 0]
    edges[2].start = [radius * Math.cos(angle), radius * Math.sin(angle), 0]
    edges[2].end = [radius * Math.cos(low), radius * Math.sin(low), 0]
    return {
        edges,
        chains: [
            { sourceIndex: 0, samples: inner },
            { sourceIndex: 1, samples: line(inner.at(-1), outer[2]) },
            {
                sourceIndex: 2,
                samples: outer,
                splitSampleRanges: [
                    [3, 5],
                    [0, 2]
                ]
            },
            { sourceIndex: 3, samples: line(outer[3], inner[0]) }
        ]
    }
}

for (const [angle, radius, rotation] of [
    [0.27, 3.1, 0],
    [0.63, 8.7, 0.41],
    [1.02, 0.23, -0.72]
]) {
    for (const reversed of [false, true]) {
        test(`physical planar pcurves preserve a seam split at angle ${angle}, reverse ${reversed}`, () => {
            const { chains, edges } = sectorWire(angle, radius, rotation)
            const physical = buildPhysicalPlanarWire(chains, edges, reversed)
            assert.equal(physical.length, 5)
            assert.ok(physical.every((piece) => piece.topologyConnected))
            const traversal = physical.map((piece) => (piece.reversed ? piece.samples.slice().reverse() : piece.samples))
            for (let index = 0; index < traversal.length; index += 1) {
                assert.deepEqual(traversal[index].at(-1).uv, traversal[(index + 1) % traversal.length][0].uv)
            }
            assert.equal(physical.filter((piece) => piece.sourceIndex === 2).length, 2)
        })
    }
}
