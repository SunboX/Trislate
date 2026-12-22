import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplinePrecontrol } from '../../../src/mesh/sampler/bspline/refinement/precontrol-and-scale.mjs'

/**
 * Supplies the two indexed link slots read during triangle vertex lookup and selects each triangle in allocation order.
 * @param {Array<Array<number|string>>} triplets Node keys supplied by the shot triangles.
 * @returns {object} Replay graph with the minimum-size circle selector.
 */
function selectedDomain(triplets) {
    const links = new Map()
    const triangles = new Map()
    for (const [index, [first, second, third]] of triplets.entries()) {
        const slot = 2 * index
        links.set(slot, { firstNode: first, lastNode: second })
        links.set(slot + 1, { firstNode: third, lastNode: first })
        triangles.set(index, { edgeIds: [slot, 0, slot + 1], edgeOrientations: [true, true, true] })
    }
    return { triangles, links, computedCircleSelection: { selectTriangleIds: () => triangles.keys() } }
}

test('minimum-size visits retain duplicate suppression, strict distance and early exit across stamp rollover', () => {
    const graph = selectedDomain([[0, -1, 0], ['0', -1, 2], [2, 3, 4]])
    const workspace = { stamps: new Uint32Array([1, 1]), generation: 0xffffffff, active: false }
    const accesses = []
    const evaluations = new Proxy([], {
        get(target, key) {
            accesses.push(key)
            return { position: [key === '3' ? 0 : 1, 0, 0] }
        }
    })
    for (let generation = 1; generation <= 2; generation += 1) {
        accesses.length = 0
        assert.equal(BsplinePrecontrol.rejectCandidateByMinSize([0, 0], [0, 0, 0], { replayState: graph }, evaluations, 1, graph, workspace), true)
        assert.deepEqual(accesses, ['0', '-1', '0', '2', '3'])
        assert.equal(workspace.generation, generation)
        assert.equal(workspace.active, false)
    }
})

test('a nested minimum-size query and a throwing coordinate reader release and preserve their respective node sets', () => {
    const graph = selectedDomain([[0, 1, 0], [1, 2, 0]])
    const mesh = { replayState: graph }
    const workspace = { stamps: new Uint32Array(3), generation: 0, active: false }
    const innerReads = []
    const outerReads = []
    const inner = new Proxy([], {
        get(target, key) {
            innerReads.push(key)
            return { position: [2, 0, 0] }
        }
    })
    const outer = new Proxy([], {
        get(target, key) {
            outerReads.push(key)
            if (key === '1') {
                assert.equal(BsplinePrecontrol.rejectCandidateByMinSize([0, 0], [0, 0, 0], mesh, inner, 1, graph, workspace), false)
            }
            if (key === '2') {
                throw new RangeError('unavailable coordinate')
            }
            return { position: [2, 0, 0] }
        }
    })
    assert.throws(() => BsplinePrecontrol.rejectCandidateByMinSize([0, 0], [0, 0, 0], mesh, outer, 1, graph, workspace), /unavailable coordinate/)
    assert.deepEqual(innerReads, ['0', '1', '2'])
    assert.deepEqual(outerReads, ['0', '1', '2'])
    assert.equal(workspace.active, false)
    assert.equal(workspace.generation, 1)
    assert.equal(BsplinePrecontrol.rejectCandidateByMinSize([0, 0], [0, 0, 0], mesh, inner, 1, graph, workspace), false)
    assert.equal(workspace.generation, 2)
})
