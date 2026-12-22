import assert from 'node:assert/strict'
import test from 'node:test'
import { NodeLinkIncidence } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'

/**
 * Produces a repeatable pseudo-random sequence.
 * @param {number} seed Initial state.
 * @returns {(count: number) => number} Generator of integers in [0, count).
 */
function integerSource(seed) {
    let state = seed >>> 0
    return (count) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return Math.floor((state / 2 ** 32) * count)
    }
}

/**
 * Formats an unordered node pair.
 * @param {number} first One node.
 * @param {number} last Other node.
 * @returns {string} Key shared by both directions.
 */
function pairKey(first, last) {
    return first < last ? `${first},${last}` : `${last},${first}`
}

for (const readLists of [false, true]) {
    test(`endpoint lookup through ${readLists ? 'partly read' : 'unread'} node lists equals a table of node pairs`, () => {
        const pick = integerSource(readLists ? 11 : 3)
        const incidence = new NodeLinkIncidence()
        /** @type {Map<number, {firstNode: number, lastNode: number}>} */
        const links = new Map()
        /** @type {Map<string, number>} */
        const pairs = new Map()
        /** @type {Map<number, number[]>} */
        const lists = new Map()
        const queue = []
        let nextId = 1
        const nodeCount = 24
        for (let step = 0; step < 4000; step += 1) {
            // Node 0 collects many links, like an auxiliary super node.
            const first = pick(4) === 0 ? 0 : pick(nodeCount)
            const last = pick(nodeCount)
            const key = pairKey(first, last)
            const present = pairs.get(key)
            if (present !== undefined) {
                const { firstNode, lastNode } = links.get(present)
                incidence.remove(firstNode, present, 0)
                if (lastNode !== firstNode) {
                    incidence.remove(lastNode, present, 1)
                }
                for (const node of new Set([firstNode, lastNode])) {
                    lists.set(
                        node,
                        lists.get(node).filter((id) => id !== present)
                    )
                }
                pairs.delete(key)
                queue.push(present)
            } else {
                const id = queue.length > 3 ? queue.shift() : nextId++
                links.set(id, { firstNode: first, lastNode: last })
                incidence.append(first, id, 0)
                if (last !== first) {
                    incidence.append(last, id, 1)
                }
                for (const node of new Set([first, last])) {
                    lists.set(node, [...(lists.get(node) ?? []), id])
                }
                pairs.set(key, id)
            }
            if (readLists && step % 37 === 0) {
                incidence.get(pick(nodeCount))
            }
            const queryFirst = pick(nodeCount + 2)
            const queryLast = pick(nodeCount + 2)
            assert.equal(incidence.findLink(queryFirst, queryLast, links), pairs.get(pairKey(queryFirst, queryLast)))
            assert.equal(incidence.findLink(last, first, links), pairs.get(key))
            assert.deepEqual(incidence.linkIdsOf(queryFirst), lists.get(queryFirst) ?? [])
        }
        const copied = incidence.linkIdsOf(0)
        const before = copied.slice()
        copied.length = 0
        assert.deepEqual(incidence.linkIdsOf(0), before, 'A copy is independent of the incidence')
        incidence.publish()
        for (const [key, id] of pairs) {
            const [first, last] = key.split(',').map(Number)
            assert.equal(incidence.findLink(first, last, links), id)
        }
    })
}
