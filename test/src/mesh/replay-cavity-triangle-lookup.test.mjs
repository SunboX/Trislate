import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayCavity } from '../../../src/mesh/sampler/bspline/polygons/cavity-replay.mjs'

test('cavity deletion reads each observable circle candidate and follows a replacement triangle domain', () => {
    for (const capture of [false, true]) {
        const triangle = { id: 1, edgeIds: [1, 2, 3], edgeOrientations: [true, false, true] }
        const replacement = new Map([[1, triangle]])
        const original = new Map([[1, triangle]])
        const reads = []
        const state = {
            triangles: original,
            links: new Map([
                [1, { id: 1, firstNode: 0, lastNode: 1, triangleIds: [1] }],
                [2, { id: 2, firstNode: 2, lastNode: 1, triangleIds: [1] }],
                [3, { id: 3, firstNode: 2, lastNode: 0, triangleIds: [1] }]
            ])
        }
        /**
         * Publishes the replacement domain as the circle candidate is inspected.
         * @param {number} id Selected candidate.
         * @returns {undefined} The first read has no triangle representation.
         */
        original.get = (id) => {
            reads.push(['first', id])
            state.triangles = replacement
            return undefined
        }
        /**
         * Records which subsequent inspections reach the replacement domain.
         * @param {number} id Candidate or seed element.
         * @returns {typeof triangle|undefined} Current mutable element.
         */
        replacement.get = (id) => {
            reads.push(['replacement', id])
            return Map.prototype.get.call(replacement, id)
        }
        const cavity = ReplayCavity.collectCavityLoopEdges([], state, [0, 0], 1, [1, 8], capture)
        assert.deepEqual(reads, [['first', 1], ['replacement', 8], ['replacement', 1], ['replacement', 1]])
        assert.equal(original.has(1), true)
        assert.equal(replacement.has(1), false)
        assert.deepEqual([...cavity.loopEdges], [[1, true], [2, false], [3, true]])
        if (capture) {
            assert.deepEqual(cavity.deletedTriangles, new Set([1]))
            assert.deepEqual(cavity.deletedTriangleNodes.get(1), [0, 1, 2])
        }
    }
})
