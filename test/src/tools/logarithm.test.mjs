import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { logarithmData } from '../../../tools/math/logarithm.mjs'

test('the logarithm grid search reproduces all center and residual values', async () => {
    const file = new URL('../../../src/brep/surfaces/analytic/numeric/logarithm-data.mjs', import.meta.url)
    const source = await readFile(file, 'utf8')
    assert.equal(source.replace(/\r\n/g, '\n'), logarithmData())
})
