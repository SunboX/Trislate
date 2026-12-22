import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { trigonometryData } from '../../../tools/math/trigonometry.mjs'

test('octant boundaries and split angles regenerate from the arctangent series', async () => {
    const file = new URL('../../../src/brep/surfaces/analytic/numeric/trigonometry-data.mjs', import.meta.url)
    assert.equal(trigonometryData(), await readFile(file, 'utf8'))
})
