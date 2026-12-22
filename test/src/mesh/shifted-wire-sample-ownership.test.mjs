import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplineWireShifts } from '../../../src/mesh/sampler/bspline/wires/shifts.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'

test('a shifted periodic wire publishes independent XYZ and UV samples in both traversal directions', () => {
    const support = { type: 'linear_extrusion', basisCurve: { type: 'circle', domain: [0, 2 * Math.PI] } }
    const corners = [[1, 0], [2, 0], [2, 1], [1, 1]]
    const edges = corners.map((_, index) => ({ id: index + 1, start: [1, 2, 3], end: [2, 3, 4], startVertexId: index, endVertexId: (index + 1) % 4 }))
    for (const reversed of [false, true]) {
        const chains = edges.map((_, index) => [corners[index], corners[(index + 1) % 4]].map(([u, v], parameter) => ({
            parameter, uv: [u, v], position: WorkingPoint.retain([u, v, -0], [u * 10, v * 10, -0], 10)
        })))
        assert.equal(BsplineWireShifts.fix(edges, chains, support, {}, reversed), chains)

        for (const sample of chains[1]) {
            sample.uv[0] += 2 * Math.PI
        }
        const original = structuredClone(chains)
        const result = BsplineWireShifts.fix(edges, chains, support, {}, reversed)
        assert.notEqual(result, chains)
        for (let edge = 0; edge < edges.length; edge++) {
            for (let end = 0; end < 2; end++) {
                const expected = corners[(edge + end) % corners.length]
                const sample = result[edge][end]
                assert.deepEqual(sample.uv, expected)
                assert.notEqual(sample.position, chains[edge][end].position)
                assert.notEqual(sample.uv, chains[edge][end].uv)
                assert.deepEqual(WorkingPoint.read(sample.position, 10), [expected[0] * 10, expected[1] * 10, -0])
                sample.position[0] = 77
                sample.uv[0] = 88
            }
        }
        assert.deepEqual(chains, original)
    }
})
