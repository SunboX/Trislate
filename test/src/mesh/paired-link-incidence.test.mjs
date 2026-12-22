import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { CavityEdges } from '../../../src/mesh/sampler/bspline/polygons/cavity-edge-workspace.mjs'
import { NodeLinkIncidence } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('paired endpoint insertion preserves adjacency order through ID reuse, growth and publication', () => {
    const paired = new NodeLinkIncidence()
    const singles = new NodeLinkIncidence()
    /**
     * Compares a new paired link against separate Delaunay mesh topology endpoint appends.
     * @param {number} first Start vertex.
     * @param {number} last Distinct end vertex.
     * @param {number} id Allocated reference link ID.
     * @returns {void} Updates both adjacency structures and checks insertion order.
     */
    function attach(first, last, id) {
        paired.appendPair(first, last, id)
        singles.append(first, id, 0)
        singles.append(last, id, 1)
        assert.deepEqual([...paired.copyToMap()], [...singles.copyToMap()])
    }
    attach(1, 2, 1)
    attach(3, 4, 2)
    attach(1, 3, 3)
    attach(4, 2, 4)
    attach(1, 3, 3)
    for (const incidence of [paired, singles]) {
        incidence.remove(1, 3, 0)
        incidence.remove(3, 3, 1)
    }
    attach(4, 1, 3)
    attach(3, 2, 129)
    const held = paired.get(1)
    singles.get(1)
    attach(1, 3, 5)
    assert.equal(paired.get(1), held)
    const live = paired.publish()
    singles.publish()
    attach(4, 3, 6)
    assert.deepEqual([...live], [...singles.publish()])
})

test('reused cavity storage exposes only the current reference map after cancellation, shrinking and rehashing', async () => {
    const referencePath = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(referencePath)()
    const state = {}
    for (const size of [125, 1, 53, 102, 3, 0]) {
        const edges = CavityEdges.acquire(state)
        const operations = []
        const signs = new Map()
        assert.deepEqual(edges.computedInfos(), [])
        for (let index = 0; index < size; index++) {
            // Deliberately collide in the first 101 reference buckets, then cancel and rebind a subset.
            const id = 101 * index + 1
            const positive = index % 2 === 0
            const info = positive ? id : -id
            assert.equal(edges.toggleInfo(info), false)
            operations.push({ operation: 'add', value: id })
            signs.set(id, positive)
            if (index % 5 === 0) {
                assert.equal(edges.toggleInfo(info), true)
                operations.push({ operation: 'add', value: id }, { operation: 'remove', value: id })
                assert.equal(edges.toggleInfo(-info), false)
                operations.push({ operation: 'add', value: id })
                signs.set(id, !positive)
            }
        }
        const oracle = reference.TraceIntegerDataMap(operations)
        assert.equal(oracle.success, true)
        assert.deepEqual(edges.computedEntries(), oracle.order.map((id) => [id, signs.get(id)]))
        // A caller-edited orientation forces even a shrunken map into the general data structure.
        // Include the insertion in the trace because it can trigger a full rehash.
        edges.toggle(2, 'forward')
        signs.set(2, 'forward')
        operations.push({ operation: 'add', value: 2 })
        const migrated = reference.TraceIntegerDataMap(operations)
        assert.equal(migrated.success, true)
        assert.deepEqual(edges.computedEntries(), migrated.order.map((id) => [id, signs.get(id)]))
        edges.release()
    }
})
