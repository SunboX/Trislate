import assert from 'node:assert/strict'
import test from 'node:test'
import { createUvNodeRegistry } from '../../../src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs'

test('reference UV registration uses strict geometric coincidence and nearest reverse-insertion order', () => {
    const registry = createUvNodeRegistry(1e-7, 1e-7)
    assert.equal(registry.register([0, 0]), 0)
    assert.equal(registry.register([1e-7, 0]), 1)
    assert.equal(registry.register([0.5e-7, 0]), 1)
    assert.equal(registry.register([0.25e-7, 0]), 0)
    assert.equal(registry.register([0.75e-7, 0.75e-7]), 1)
    assert.equal(registry.size, 2)
})

test('reference UV inspector selects its circular or rectangular test from squared V tolerance', () => {
    const circular = createUvNodeRegistry(1e-7, 1e-7)
    circular.register([0, 0])
    assert.equal(circular.find([0.8e-7, 0.8e-7]), -1)
    const rectangular = createUvNodeRegistry(1e-3, 2e-3)
    rectangular.register([0, 0])
    assert.equal(rectangular.find([0.8e-3, 1.8e-3]), 0)
    assert.equal(rectangular.find([1e-3, 0]), -1)
})

test('reference UV cell lookup spans negative cell boundaries and preserves translated coordinates', () => {
    for (const translation of [
        [-1.4e-6, -1.4e-6],
        [23.25, -61.5]
    ]) {
        const registry = createUvNodeRegistry(1e-7, 1e-7)
        registry.register(translation)
        assert.equal(registry.register([translation[0] + 2e-8, translation[1] - 3e-8]), 0)
        assert.equal(registry.register([translation[0] + 2e-7, translation[1]]), 1)
    }
})
