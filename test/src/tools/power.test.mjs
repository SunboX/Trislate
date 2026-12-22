import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { CENTERS, LOG_TWO, START } from '../../../src/brep/surfaces/analytic/numeric/power-centers.mjs'
import { powerData } from '../../../tools/math/power.mjs'

test('the power logarithm centers and residuals regenerate from the reciprocal grid', async () => {
    const file = new URL('../../../src/brep/surfaces/analytic/numeric/power-centers.mjs', import.meta.url)
    assert.equal(powerData(), (await readFile(file, 'utf8')).replace(/\r\n/g, '\n'))
})

test('power reduction keeps the logarithm argument small across a complete octave', () => {
    assert.equal(CENTERS.length, 128)
    assert.ok(Number.isInteger(LOG_TWO[0] * 2 ** 43))
    for (const [index, [reciprocal, leading]] of CENTERS.entries()) {
        assert.ok(Number.isInteger(leading * 2 ** 43))
        // The residual z q - 1 increases with z, so checking both endpoints
        // bounds it throughout the cell, including the one that straddles 1.
        for (const edge of [index, index + 1]) {
            const position = START + edge / 256
            const z = position < 1 ? position : 2 * position - 1
            assert.ok(Math.abs(z * reciprocal - 1) < 0.006)
        }
    }
})
