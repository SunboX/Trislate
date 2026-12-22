import { MeshFaceChecker } from '../../../src/mesh/sampler/triangulation/mesh-face-checker.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('same-wire zero-area crossing retains the reference strict area comparison at zero and underflow', () => {
    const wires = [[
        { edgeId: 31, points: [[-2, -1], [2, 1]] },
        { edgeId: 19, points: [[-2, 1], [2, -1]] }
    ]]
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, 0.001)], [])
    for (const deflection of [0, -0, Number.MIN_VALUE, NaN]) {
        assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, deflection)], [31, 19])
    }
    wires[0].reverse()
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, 0)], [19, 31])
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires.map((wire) => wire.slice(0, 1)), 0)], [])
})

test('touching finite endpoints and disjoint wires preserve the order of genuine cross-wire selections', () => {
    const wires = [
        [{ edgeId: 5, points: [[-2, 0], [2, -0]] }],
        [{ edgeId: 8, points: [[-2, -0], [0, 3]] }, { edgeId: 9, points: [[1, 2], [1, -2]] }],
        [{ edgeId: 4, points: [[20, 1], [22, 3]] }],
        [{ edgeId: 3, points: [[-1, -1], [-1, 2]] }]
    ]
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, 0.1)], [5, 9, 3, 8])
    wires[1][0].points[1] = [-2, -1]
    assert.deepEqual([...MeshFaceChecker.collectIntersectingEdges(wires, 0.1)], [5, 9, 3])
})
