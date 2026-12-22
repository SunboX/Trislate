import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'

import { solveSvd } from '../../../src/brep/numeric/svd.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

test('SVD solutions match the reference for regular, singular and rectangular systems', async () => {
    const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    assert.equal(typeof reference.TraceSvdSolve, 'function')
    const systems = [
        { matrix: [[-2]], rhs: [3] },
        { matrix: [[0]], rhs: [-1] },
        { matrix: [[-0]], rhs: [1] },
        { matrix: [[1, 0], [0, 1]], rhs: [2, -3] },
        { matrix: [[0, 1], [1, 0]], rhs: [2, -3] },
        { matrix: [[4, 1], [1, 3]], rhs: [2, 7] },
        { matrix: [[0, 0], [0, 0]], rhs: [2, 7] },
        { matrix: [[1, 2], [2, 4]], rhs: [3, 6] },
        { matrix: [[1, 0], [0, 1.0000001e-6]], rhs: [2, 7] },
        { matrix: [[1, 0], [0, 0.9999999e-6]], rhs: [2, 7] },
        { matrix: [[1, 0], [0, 1e-6]], rhs: [2, 7] },
        { matrix: [[1, 0], [0, 1e-8]], rhs: [2, 7], epsilon: 1e-10 },
        { matrix: [[1, 2, 3], [2, 1, -1]], rhs: [4, 5] },
        { matrix: [[1, 2], [2, 1], [-1, 3]], rhs: [4, 5, 6] },
        { matrix: [[1, -2, 3]], rhs: [4] },
        { matrix: [[1], [-2], [3]], rhs: [4, 5, -6] },
        { matrix: [[1, 3, -2], [7, 4, 5], [2, -3, 1]], rhs: [2, 8, -4] },
        { matrix: [[4, -1, 3, 7], [-2, 5, 0, 8], [3, 9, 1, -6], [1, 4, -3, 2]], rhs: [2, 8, -4, 3] },
        {
            matrix: [[68548.249999999956, 2.421481001824155e-10], [2.421481001824155e-10, 6.65915686850517e-14]],
            rhs: [7.476735101913718, 2.6414116831568069e-14]
        }
    ]
    for (const scale of [1e-100, 1e100]) {
        systems.push({ matrix: [[4 * scale, scale], [scale, 3 * scale]], rhs: [2 * scale, 7 * scale] })
    }
    for (const system of systems) {
        const snapshot = structuredClone(system)
        const expected = reference.TraceSvdSolve(system)
        assert.equal(expected.success, true, JSON.stringify(system))
        assert.deepEqual(solveSvd(system.matrix, system.rhs, system.epsilon), expected.solution, JSON.stringify(system))
        assert.deepEqual(system, snapshot)
    }
})

test('SVD rejects malformed dense systems', () => {
    for (const [matrix, rhs, epsilon] of [
        [[], []],
        [[[1], [2, 3]], [1, 2]],
        [[[1]], []],
        [[[Number.NaN]], [1]],
        [[[1]], [Number.POSITIVE_INFINITY]],
        [[[1, , 2]], [1]],
        [[[1], , [2]], [1, 2, 3]],
        [[[1]], new Array(1)],
        [[[1]], [1], -1]
    ]) {
        assert.equal(solveSvd(matrix, rhs, epsilon), null)
    }
})

test('the minimum-norm solver splits an unconstrained sum evenly and respects binary scaling', () => {
    for (const scale of [2 ** -850, 1, 2 ** 850]) {
        const result = solveSvd([[scale, scale]], [6 * scale])
        assert.ok(result)
        assert.ok(Math.abs(result[0] - 3) < 1e-14)
        assert.ok(Math.abs(result[1] - 3) < 1e-14)
    }
    assert.deepEqual(solveSvd([[Number.MIN_VALUE]], [Number.MIN_VALUE]), [1])
})

test('binary scaling preserves small nonzero components alongside very large ones', () => {
    const large = 2 ** 900
    const small = 2 ** -500
    const identity = [[1, 0], [0, 1]]
    assert.deepEqual(solveSvd(identity, [large, small]), [large, small])
    assert.deepEqual(solveSvd(identity, [Number.MIN_VALUE, large]), [Number.MIN_VALUE, large])
    assert.deepEqual(solveSvd([[large, 0], [0, small]], [large, small], 0), [1, 1])
})
