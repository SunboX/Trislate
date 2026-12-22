import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'

/**
 * Creates a deterministic generator so every run binds the same circles.
 * @param {number} seed Unsigned 32-bit start state.
 * @returns {() => number} Generator of uniform numbers in [0, 1).
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let mixed = Math.imul(state ^ (state >>> 15), state | 1)
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * Builds nodes on a jittered grid; equal indices give the degenerate triples circle construction rejects.
 * @param {() => number} random Uniform generator.
 * @returns {number[][]} UV nodes.
 */
function createNodes(random) {
    const nodes = []
    for (let index = 0; index < 60; index += 1) {
        nodes.push([(index % 8) + random() * 0.5, Math.floor(index / 8) + random() * 0.5])
    }
    return nodes
}

/**
 * Applies one bind and delete script on a numeric selector and on one that keeps records from the start.
 * The record-keeping selector is the reference: its Map order is the first successful bind order.
 * @param {number[][]} nodes UV nodes.
 * @param {Array<['bind', number, number, number, number]|['delete', number]|['publish']>} script Operations in order.
 * @returns {{lazy: object, eager: object}} Both selectors after the script.
 */
function replay(nodes, script) {
    const lazy = ReplayCircumcircleSelection.buildCircleSelectionContext(nodes, nodes)
    const eager = ReplayCircumcircleSelection.buildCircleSelectionContext(nodes, nodes)
    assert.equal(eager.circles.size, 0)
    for (const step of script) {
        if (step[0] === 'bind') {
            assert.equal(lazy.bindNodeValues(step[1], step[2], step[3], step[4]), eager.bindNodeValues(step[1], step[2], step[3], step[4]))
        } else if (step[0] === 'delete') {
            lazy.deleteTriangle(step[1])
            eager.deleteTriangle(step[1])
        } else {
            assert.deepEqual([...lazy.circles], [...eager.circles])
        }
    }
    return { lazy, eager }
}

/**
 * Compares records, their order, the cell lists and a few inspections of both selectors.
 * @param {{lazy: object, eager: object}} selectors Selectors that replayed the same script.
 * @param {number[][]} nodes UV nodes used as query points.
 * @returns {number[]} Record IDs in Map order.
 */
function assertSameRecords({ lazy, eager }, nodes) {
    assert.deepEqual([...lazy.cells], [...eager.cells])
    const records = [...lazy.circles]
    assert.deepEqual(records, [...eager.circles])
    assert.equal(lazy.circles, lazy.circles, 'the published Map stays the same object')
    for (let index = 0; index < nodes.length; index += 7) {
        assert.deepEqual(lazy.selectTriangleIds(nodes[index]), eager.selectTriangleIds(nodes[index]))
    }
    return records.map(([id]) => id)
}

test('an empty selector and a single binding publish their records', () => {
    const nodes = createNodes(createRandom(1))
    assert.deepEqual(assertSameRecords(replay(nodes, []), nodes), [])
    assert.deepEqual(assertSameRecords(replay(nodes, [['bind', 1, 0, 1, 9]]), nodes), [1])
    assert.deepEqual(assertSameRecords(replay(nodes, [['bind', 4097, 0, 1, 9]]), nodes), [4097])
    // A rejected triple binds nothing, so no record appears.
    assert.deepEqual(assertSameRecords(replay(nodes, [['bind', 3, 5, 5, 9]]), nodes), [])
})

test('ascending first bindings publish in ID order across gaps, rejections, deletions and rebinds', () => {
    const nodes = createNodes(createRandom(2))
    const script = [
        ['bind', 2, 0, 1, 9],
        ['bind', 3, 4, 4, 12],
        ['bind', 63, 1, 2, 10],
        ['bind', 64, 2, 3, 11],
        ['delete', 2],
        ['bind', 2, 9, 10, 17],
        ['bind', 200, 3, 4, 12],
        ['delete', 64],
        ['bind', 63, 20, 21, 29],
        ['bind', 1000, 5, 6, 14]
    ]
    assert.deepEqual(assertSameRecords(replay(nodes, script), nodes), [2, 63, 64, 200, 1000])
})

test('a first binding below an earlier one keeps the first-bind order from then on', () => {
    const nodes = createNodes(createRandom(3))
    const script = [
        ['bind', 2049, 0, 1, 9],
        ['bind', 2, 1, 2, 10],
        ['bind', 5000, 2, 3, 11],
        ['bind', 1, 3, 4, 12],
        ['bind', 2049, 4, 5, 13],
        ['bind', 2050, 5, 6, 14]
    ]
    assert.deepEqual(assertSameRecords(replay(nodes, script), nodes), [2049, 2, 5000, 1, 2050])
    // The earlier, smaller ID was only rejected before, so its first binding still arrives out of order.
    const rejectedFirst = [
        ['bind', 5, 7, 7, 15],
        ['bind', 9, 0, 1, 9],
        ['bind', 5, 1, 2, 10],
        ['bind', 7, 2, 3, 11],
        ['delete', 9],
        ['bind', 9, 3, 4, 12]
    ]
    assert.deepEqual(assertSameRecords(replay(nodes, rejectedFirst), nodes), [9, 5, 7])
    // Rebinding the newest ID is not a first binding and leaves the ascending order in place.
    const repeated = [
        ['bind', 8, 0, 1, 9],
        ['bind', 8, 1, 2, 10],
        ['delete', 8],
        ['bind', 8, 2, 3, 11],
        ['bind', 6, 3, 4, 12]
    ]
    assert.deepEqual(assertSameRecords(replay(nodes, repeated), nodes), [8, 6])
})

test('random scripts publish the same records at any time as the record-keeping selector', () => {
    for (const [seed, ascendingShare] of [
        [11, 1],
        [12, 0.97],
        [13, 0.5],
        [14, 0]
    ]) {
        const random = createRandom(seed)
        const nodes = createNodes(random)
        const script = []
        let nextId = 1
        const publishAt = Math.floor(random() * 400)
        for (let step = 0; step < 400; step += 1) {
            const kind = random()
            if (kind < 0.2 && nextId > 1) {
                script.push(['delete', 1 + Math.floor(random() * (nextId + 3))])
                continue
            }
            let id = nextId
            if (random() < ascendingShare) {
                nextId += 1 + Math.floor(random() * 3) * Math.floor(random() * 40)
            } else {
                id = 1 + Math.floor(random() * 700)
            }
            const first = Math.floor(random() * nodes.length)
            const second = Math.floor(random() * nodes.length)
            const third = random() < 0.1 ? first : Math.floor(random() * nodes.length)
            script.push(['bind', id, first, second, third])
            if (step === publishAt && seed % 2 === 0) {
                script.push(['publish'])
            }
        }
        const ids = assertSameRecords(replay(nodes, script), nodes)
        assert.ok(ids.length > 50, `seed ${seed} binds circles`)
        const ascending = ids.every((id, index) => index === 0 || id > ids[index - 1])
        assert.equal(ascending, ascendingShare === 1, `seed ${seed} exercises the intended order`)
    }
})

test('a fork publishes the first-bind order of the numeric store it was cloned from', () => {
    const nodes = createNodes(createRandom(5))
    const selectors = replay(nodes, [
        ['bind', 10, 0, 1, 9],
        ['bind', 4, 1, 2, 10],
        ['bind', 12, 2, 3, 11],
        ['delete', 4]
    ])
    const lazyFork = selectors.lazy.clone()
    const eagerFork = selectors.eager.clone()
    assert.deepEqual([...lazyFork.circles.keys()], [10, 4, 12])
    assert.deepEqual([...lazyFork.circles], [...eagerFork.circles])
    assert.equal(lazyFork.circles.get(10), selectors.lazy.circles.get(10))
    assertSameRecords(selectors, nodes)
})
