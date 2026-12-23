import { TriangleRefinement } from '../../../src/mesh/sampler/triangulation/triangle-refinement.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { CandidateUvKeys } from '../../../src/mesh/sampler/bspline/refinement/control-node-insertion.mjs'

test('candidate membership keeps exact decimal ties, signed zeros, large values and unused-node rules', () => {
    const positions = [
        [0, -0],
        [-0, 0],
        [-1e-15, 0],
        [0.4999999999999e-12, 1],
        [0.5000000000001e-12, 1],
        [1.0000000000004, 1],
        [1.0000000000006, 1],
        [1e21, -1e22],
        [Infinity, 0],
        [NaN, NaN],
        [3, 4],
        [3.0000000000001, 4],
        [-2e15, 8e16]
    ]
    const indices = [3, 5, 7, 8, 9, 11, 12]
    const boundaryCount = 3
    const active = new Set(indices)
    const allKeys = new Set(positions.filter((uv, index) => index < boundaryCount || active.has(index)).map(TriangleRefinement.trimmedUvKey))
    for (const candidates of [
        ...positions.map((uv) => [uv]),
        positions,
        [
            [3, 4],
            [1, 1]
        ],
        [[1e-320, -0]]
    ]) {
        const keys = CandidateUvKeys.active(positions, boundaryCount, indices, candidates)
        for (const uv of candidates) assert.equal(keys.has(TriangleRefinement.trimmedUvKey(uv)), allKeys.has(TriangleRefinement.trimmedUvKey(uv)), String(uv))
    }
})
