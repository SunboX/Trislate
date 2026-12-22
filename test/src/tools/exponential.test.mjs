import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { exponentialData } from '../../../tools/math/exponential.mjs'
import { minimax } from '../../../tools/math/minimax.mjs'
import { SCALE, multiply, toNumber } from '../../../tools/math/precision.mjs'

test('the generated exponential table and compatibility coefficients reproduce exactly', async () => {
    const file = new URL('../../../src/brep/surfaces/analytic/numeric/exponential-data.mjs', import.meta.url)
    assert.equal(exponentialData(), await readFile(file, 'utf8'))
})

test('Remez exchange recovers the Chebyshev approximation of x² with and without a vanishing weight', () => {
    const unweighted = minimax((x) => multiply(x, x), 1, 0n, SCALE)
    // The monic residual on [0, 1] is T2(2x - 1)/8.
    assert.deepEqual(unweighted.map(toNumber), [-1 / 8, 1])

    const weighted = minimax((x) => multiply(x, x), 1, 0n, SCALE, (x) => x)
    // Weight x forces a root at zero. Map that endpoint to the leftmost
    // root of T3 and expand the resulting monic cubic to get the coefficients.
    const s = Math.sqrt(3) / 2
    const expected = [-3 / (2 * (1 + s) ** 2), (3 * s) / (1 + s)]
    for (const [i, coefficient] of weighted.entries()) {
        assert.ok(Math.abs(toNumber(coefficient) - expected[i]) <= Number.EPSILON)
    }
})
