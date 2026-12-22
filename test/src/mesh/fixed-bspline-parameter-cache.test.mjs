import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { FixedBsplineParameterCache } from '../../../src/brep/surfaces/bspline/evaluation/fixed-bspline-parameter-cache.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

test('stores exact span and numeric parameter identities', () => {
    const cache = new FixedBsplineParameterCache(8)
    const firstValue = [1, 2]
    const secondValue = [3, 4]

    assert.equal(cache.get(3, 0.25), undefined)
    cache.set(3, 0.25, firstValue)
    cache.set(4, 0.25, secondValue)

    assert.strictEqual(cache.get(3, 0.25), firstValue)
    assert.strictEqual(cache.get(4, 0.25), secondValue)
    assert.equal(cache.get(3, 0.5), undefined)
    assert.equal(cache.size, 2)
})

test('uses reference Map equivalence for negative and positive zero', () => {
    const cache = new FixedBsplineParameterCache(8)
    const value = [7]

    cache.set(2, -0, value)

    assert.strictEqual(cache.get(2, 0), value)
    assert.equal(cache.size, 1)
})

test('overwrites an existing exact key without growing or clearing', () => {
    const cache = new FixedBsplineParameterCache(2)
    const firstValue = [1]
    const replacementValue = [2]

    cache.set(1, 0.1, firstValue)
    cache.set(1, 0.1, replacementValue)
    assert.equal(cache.size, 1)
    cache.set(2, 0.2, firstValue)
    cache.set(1, 0.1, replacementValue)

    assert.strictEqual(cache.get(1, 0.1), replacementValue)
    assert.strictEqual(cache.get(2, 0.2), firstValue)
    assert.equal(cache.size, 2)
})

test('clears before inserting a new leaf at the configured bound', () => {
    const cache = new FixedBsplineParameterCache(2)
    const firstValue = [1]
    const secondValue = [2]
    const thirdValue = [3]

    cache.set(1, 0.1, firstValue)
    cache.set(2, 0.2, secondValue)
    cache.set(3, 0.3, thirdValue)

    assert.equal(cache.get(1, 0.1), undefined)
    assert.equal(cache.get(2, 0.2), undefined)
    assert.strictEqual(cache.get(3, 0.3), thirdValue)
    assert.equal(cache.size, 1)
})

test('clears every span map and resets the leaf count', () => {
    const cache = new FixedBsplineParameterCache(4)
    cache.set(1, 0.1, [1])
    cache.set(2, 0.2, [2])

    cache.clear()

    assert.equal(cache.get(1, 0.1), undefined)
    assert.equal(cache.get(2, 0.2), undefined)
    assert.equal(cache.size, 0)
})

test('preserves exact values while switching between active span maps', () => {
    const cache = new FixedBsplineParameterCache(8)
    const firstValue = [1]
    const secondValue = [2]
    const otherSpanValue = [3]
    cache.set(3, 0.1, firstValue)
    cache.set(3, 0.2, secondValue)
    cache.set(4, 0.1, otherSpanValue)

    assert.strictEqual(cache.get(3, 0.1), firstValue)
    assert.strictEqual(cache.get(3, 0.2), secondValue)
    assert.strictEqual(cache.get(4, 0.1), otherSpanValue)

    cache.clear()
    assert.equal(cache.get(3, 0.1), undefined)
    assert.equal(cache.get(3, 0.2), undefined)
    assert.equal(cache.get(4, 0.1), undefined)
})

test('keeps a single-entry fast path ahead of nested exact-parameter maps', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/fixed-bspline-parameter-cache.mjs'),
        'utf8'
    )

    assert.match(source, /#lastSpan/)
    assert.match(source, /span === this\.#lastSpan && parameter === this\.#lastParameter/)
    assert.match(source, /#lastSpanEntries/)
    assert.match(source, /span\s*===\s*this\.#lastSpan\s*\?\s*this\.#lastSpanEntries/)
    assert.match(source, /this\.#lastSpanEntries\s*=\s*undefined/)
})
