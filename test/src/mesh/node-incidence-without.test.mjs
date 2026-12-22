import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import { NodeLinkIncidence } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'

/**
 * Asserts that the copy equals the filter-based reference and leaves the source untouched.
 * @param {Array<unknown>} list Source incidence list.
 * @param {unknown} edge Link to leave out.
 * @returns {void}
 */
function assertMatchesFilter(list, edge) {
    const before = list.slice()
    const expected = list.filter((entry) => entry !== edge)
    const actual = NodeLinkIncidence.without(list, edge)
    assert.notEqual(actual, list)
    assert.equal(actual.length, expected.length)
    assert.deepStrictEqual(actual, expected)
    for (let index = 0; index < actual.length; index++) {
        assert.ok(index in actual, 'the copy is dense')
        assert.ok(Object.is(actual[index], expected[index]))
    }
    assert.equal(list.length, before.length)
    assert.deepStrictEqual(list, before)
}

test('an incidence copy without one link equals the filter result', () => {
    const sparse = [1, 2, 3, 4, 5]
    delete sparse[1]
    delete sparse[4]
    const trailing = [1, 2]
    trailing.length = 5
    const cases = [
        [[], 1],
        [[1], 1],
        [[1], 2],
        [[1, 2, 3, 4], 1],
        [[1, 2, 3, 4], 3],
        [[1, 2, 3, 4], 4],
        [[1, 2, 3, 4], 9],
        [[7, 7, 7], 7],
        [[7, 1, 7, 2, 7, 3], 7],
        [[1, 7, 7, 2], 7],
        [[Number.NaN, 1, Number.NaN], Number.NaN],
        [[0, -0, 1], 0],
        [[0, -0, 1], -0],
        [[undefined, 1, undefined, 2], undefined],
        [[undefined, 1, undefined, 2], 1],
        [[null, 1, undefined], null],
        [['0,1', '1,2', '0,1'], '0,1'],
        [['1', 1, '1'], 1],
        [sparse, 3],
        [sparse, undefined],
        [trailing, 2],
        [new Array(4), undefined],
        [Array.from({ length: 200 }, (unusedValue, index) => index % 9), 4]
    ]
    for (const [list, edge] of cases) {
        assertMatchesFilter(list, edge)
    }
})

test('an incidence copy matches the filter result on random lists', () => {
    let state = 12345
    /**
     * Steps a linear congruential generator.
     * @returns {number} Next pseudo-random value.
     */
    const random = () => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0
        return state / 4294967296
    }
    for (let round = 0; round < 3000; round++) {
        const list = Array.from({ length: Math.floor(random() * 24) }, () => Math.floor(random() * 6))
        assertMatchesFilter(list, Math.floor(random() * 7))
    }
})

test('removing a node edge replaces the list and leaves the previous array to its readers', () => {
    const previous = [1, 2, 3, 2]
    const edgesByNode = new Map([
        [0, previous],
        [1, [5]]
    ])
    ReplayLinks.removeMeshNodeEdge(edgesByNode, 0, 2)
    assert.deepStrictEqual(previous, [1, 2, 3, 2])
    assert.notEqual(edgesByNode.get(0), previous)
    assert.deepStrictEqual(edgesByNode.get(0), [1, 3])
    ReplayLinks.removeMeshNodeEdge(edgesByNode, 0, 8)
    assert.deepStrictEqual(edgesByNode.get(0), [1, 3])
    ReplayLinks.removeMeshNodeEdge(edgesByNode, 1, 5)
    assert.equal(edgesByNode.has(1), false)
    ReplayLinks.removeMeshNodeEdge(edgesByNode, 4, 5)
    assert.deepStrictEqual([...edgesByNode.keys()], [0])
})

test('a materialized incidence list is replaced on removal and keeps its order', () => {
    const incidence = new NodeLinkIncidence()
    incidence.append(3, 1, 0)
    incidence.append(3, 2, 0)
    incidence.append(3, 4, 1)
    const materialized = incidence.get(3)
    assert.deepStrictEqual(materialized, [1, 2, 4])
    incidence.remove(3, 2, 0)
    assert.deepStrictEqual(materialized, [1, 2, 4])
    assert.notEqual(incidence.get(3), materialized)
    assert.deepStrictEqual(incidence.get(3), [1, 4])
    incidence.remove(3, 1, 0)
    incidence.remove(3, 4, 1)
    assert.equal(incidence.has(3), false)
})
