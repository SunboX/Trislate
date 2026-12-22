import assert from 'node:assert/strict'
import test from 'node:test'

import { collectShellFaceGroups } from '../../../src/brep/topology/shells/shell-face-order.mjs'

/**
 * Builds a forward face with a single oriented wire for shell traversal.
 * @param {number} id Face identifier in the shell.
 * @param {Array<[number, boolean]>} edges Shared edge identifiers and traversal senses in wire order.
 * @returns {{id: number, sameSense: boolean, bounds: {sameSense: boolean, edges: {id: number, sameSense: boolean}[]}[]}} Face and wire.
 */
function face(id, edges) {
    return { id, sameSense: true, bounds: [{ sameSense: true, edges: edges.map(([id, sameSense]) => ({ id, sameSense })) }] }
}

test('shell extraction publishes face reversals and preserves the original forward working wires', () => {
    const faces = [face(1, [[10, true], [20, true]]), face(2, [[10, true], [30, false]]), face(3, [[30, false]])]
    const result = collectShellFaceGroups(faces)[0]
    assert.deepEqual(result.map((item) => [item.id, item.sameSense]), [[1, true], [2, false], [3, true]])
    for (const item of result) {
        assert.equal(item.sameSense === item.bounds[0].sameSense, true)
    }
    assert.deepEqual(faces.map((item) => item.sameSense), [true, true, true])
})

test('a contradictory shell rolls back pending reversals with the failed reference replacement', () => {
    const faces = [face(1, [[10, true], [20, true]]), face(2, [[10, true], [30, true]]), face(3, [[20, true], [30, true]])]
    assert.deepEqual(collectShellFaceGroups(faces), [faces])
    assert.deepEqual(faces.map((item) => item.sameSense), [true, true, true])
})
