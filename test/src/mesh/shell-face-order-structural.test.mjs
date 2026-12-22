import assert from 'node:assert/strict'
import test from 'node:test'

import { collectShellFaceGroups } from '../../../src/brep/topology/shells/shell-face-order.mjs'

test('reference split-shell traversal marks neighbors when pushed and follows stored edge order', () => {
    const first = createFace(70, [[1, true], [2, true]])
    const second = createFace(11, [[1, false], [3, true]])
    const third = createFace(90, [[2, false]])
    const fourth = createFace(5, [[3, false]])
    const isolated = createFace(80, [[9, true]])

    assert.deepEqual(faceIds(collectShellFaceGroups([isolated, first, second, third, fourth])), [[70, 90, 11, 5], [80]])
})

test('reference preserves source face order when a connected shell needs no orientation repair', () => {
    const faces = [
        createFace(70, [[1, true], [2, true]]),
        createFace(11, [[1, false], [3, true]]),
        createFace(90, [[2, false]]),
        createFace(5, [[3, false]])
    ]
    faces[0].sameSense = false
    faces[2].sameSense = false
    assert.deepEqual(faceIds(collectShellFaceGroups(faces)), [[70, 11, 90, 5]])
})

test('equal-sized shell components retain discovery order independently of STEP labels', () => {
    const faces = [
        createFace(900, [[1, true]]),
        createFace(800, [[1, false]]),
        createFace(10, [[2, true]]),
        createFace(20, [[2, false]])
    ]
    assert.deepEqual(faceIds(collectShellFaceGroups(faces)), [[900, 800], [10, 20]])
})

test('separate STEP edge entities remain distinct even when their endpoint vertices coincide', () => {
    const first = createFace(10, [[100, true]])
    const second = createFace(20, [[200, false]])
    for (const face of [first, second]) {
        face.bounds[0].edges[0].startVertexId = 1
        face.bounds[0].edges[0].endVertexId = 2
    }
    assert.deepEqual(faceIds(collectShellFaceGroups([first, second])), [[10], [20]])
})

test('polygon-loop reused edges compose the first owner orientation before shell repair', () => {
    const faces = [
        createFace(70, [[1, true], [2, true]]),
        createFace(11, [[1, true], [3, true]]),
        createFace(90, [[2, true]]),
        createFace(5, [[3, true]])
    ]
    faces[0].sameSense = false
    for (const face of faces) {
        for (const edge of face.bounds[0].edges) {
            edge.sourceCurveType = 'POLY_LOOP'
            edge.startVertexId = edge.id
            edge.endVertexId = edge.id + 100
            edge.id = -edge.id
        }
    }
    assert.deepEqual(faceIds(collectShellFaceGroups(faces)), [[70, 11, 90, 5]])
})

test('contradictory shell orientation repair preserves the input shell instead of publishing a failed DFS walk', () => {
    const faces = [
        createFace(70, [[1, true], [2, true]]),
        createFace(11, [[1, false], [3, true]]),
        createFace(90, [[2, false], [3, true]])
    ]
    assert.deepEqual(faceIds(collectShellFaceGroups(faces)), [[70, 11, 90]])
})

test('generated healed edge identities remain distinct despite coincident endpoint vertices', () => {
    const first = createFace(10, [[-100, true]])
    const second = createFace(20, [[-200, false]])
    for (const face of [first, second]) {
        face.bounds[0].edges[0].startVertexId = 1
        face.bounds[0].edges[0].endVertexId = 2
        face.bounds[0].edges[0].sourceEdgeId = 500
    }
    assert.deepEqual(faceIds(collectShellFaceGroups([first, second])), [[10], [20]])
})

/**
 * Creates a topology-only face with explicit reference edge identity and orientation.
 *
 * @param {number} id Face label.
 * @param {[number, boolean][]} edges Edge identity/orientation pairs.
 * @returns {object} Face descriptor.
 */
function createFace(id, edges) {
    return {
        id,
        sameSense: true,
        bounds: [{ sameSense: true, edges: edges.map(([edgeId, sameSense]) => ({ id: edgeId, sameSense })) }]
    }
}

/**
 * Projects grouped face descriptors to their observable order.
 *
 * @param {object[][]} groups Connected shell groups.
 * @returns {number[][]} Grouped face identifiers.
 */
function faceIds(groups) {
    return groups.map((group) => group.map((face) => face.id))
}
