import assert from 'node:assert/strict'
import test from 'node:test'
import { NodeLinkIncidence } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'
import { ReplayNodeLinkIteration } from '../../../src/mesh/sampler/bspline/polygons/replay-node-link-iterator.mjs'

test('unread endpoint lists retain reference link order through middle, head, tail and recycled-slot removal', () => {
    const links = new NodeLinkIncidence()
    for (const id of [5, 2, 91, 7]) {
        links.append(17, id, 0)
        links.append(id, id, 1)
    }
    // The old ID is substituted at different endpoints and is appended at its new reference position.
    links.remove(17, 2, 0)
    links.remove(2, 2, 1)
    links.append(39, 2, 0)
    links.append(17, 2, 1)
    links.remove(17, 5, 0)
    links.remove(17, 2, 1)
    links.append(17, 5, 0)
    links.append(17, 5, 0)
    assert.deepEqual(links.get(17), [91, 7, 5])
    assert.deepEqual(links.get(39), [2])
    assert.deepEqual([...links.keys()], [17, 5, 91, 7, 39])
    links.remove(39, 2, 0)
    links.append(39, 2, 0)
    links.remove(39, 2, 0)
    links.append(2, 2, 1)
    links.append(39, 2, 0)
    assert.deepEqual([...links.keys()], [17, 5, 91, 7, 2, 39])
    assert.deepEqual(links.get(5), [5])
    assert.equal(links.size, 6)
})

test('materialized lists follow ordinary append, replacement, deletion and writable Map publication semantics', () => {
    const links = new NodeLinkIncidence()
    links.append(9, 4, 0)
    links.append(9, 6, 1)
    links.append(3, 8, 0)
    const held = links.get(9)
    const iterator = held.values()
    assert.equal(iterator.next().value, 4)
    held.push(40)
    links.append(9, 11, 0)
    assert.deepEqual([...iterator], [6, 40, 11])
    links.remove(9, 6, 1)
    assert.deepEqual(held, [4, 6, 40, 11])
    assert.deepEqual(links.get(9), [4, 40, 11])
    const retained = links.get(9)
    const map = links.publish()
    assert.equal(Object.getPrototypeOf(map), Map.prototype)
    assert.equal(links.publish(), map)
    assert.equal(map.get(9), retained)
    map.set(9, [3, 1])
    links.append(9, 17, 0)
    assert.deepEqual(map.get(9), [3, 1, 17])
    map.delete(3)
    assert.equal(links.has(3), false)
    links.append(22, 9, 0)
    assert.deepEqual(map.get(22), [9])
})

test('vertex traversal sees delete and reappend in Map order even when publication occurs during a callback', () => {
    const links = new NodeLinkIncidence()
    links.append(12, 5, 0)
    links.append(13, 6, 0)
    links.append(14, 7, 0)
    const seen = []
    const receiver = {}
    links.forEach(function (ids, vertex, owner) {
        assert.equal(this, receiver)
        assert.equal(owner, links)
        seen.push([vertex, ids.slice()])
        if (vertex === 12) {
            links.remove(13, 6, 0)
            links.append(13, 6, 0)
            links.publish().set(15, [18])
        }
    }, receiver)
    assert.deepEqual(seen, [[12, [5]], [14, [7]], [13, [6]], [15, [18]]])
    assert.deepEqual([...links], seen)
    assert.deepEqual([...links.values()], seen.map(([, ids]) => ids))
})

test('cleanup iterators retain a removed current node and skip unlinked successors', () => {
    const links = new NodeLinkIncidence()
    for (const id of [4, 5, 6, 7]) {
        links.append(10, id, 0)
    }
    // ReplayTriangles attaches a self-link to the vertex once, even when both geometric endpoints coincide.
    links.append(20, 23, 0)
    links.append(20, 23, 0)
    assert.deepEqual(links.get(20), [23])
    ReplayNodeLinkIteration.beginLinkIteration(links)
    try {
        const first = ReplayNodeLinkIteration.iterateLinks(links, 10)
        assert.equal(first.next().value, 4)
        links.remove(10, 5, 0)
        links.remove(10, 4, 0)
        assert.equal(first.next().value, 6)
        links.remove(10, 7, 0)
        assert.deepEqual([...first], [])
        assert.deepEqual([...ReplayNodeLinkIteration.iterateLinks(links, 10)], [6])
        links.remove(20, 23, 0)
        assert.equal(links.get(20), undefined)
    } finally {
        ReplayNodeLinkIteration.endLinkIteration(links)
    }
})
