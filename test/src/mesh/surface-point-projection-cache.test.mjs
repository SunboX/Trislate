import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveCachedSurfacePointProjection } from '../../../src/mesh/sampler/geometry/surface-point-projection-cache.mjs'

test('reuses an exact surface point projection without exposing the cached array', () => {
    const cache = new Map()
    let projectionCount = 0
    const project = () => {
        projectionCount += 1
        return [0.25, 0.75]
    }

    const first = resolveCachedSurfacePointProjection(cache, 'entity:17', [1, 2, 3], project)
    first[0] = 9
    const second = resolveCachedSurfacePointProjection(cache, 'entity:17', [1, 2, 3], project)

    assert.equal(projectionCount, 1)
    assert.deepEqual(second, [0.25, 0.75])
    assert.notEqual(first, second)
})

test('keeps surface identities and signed zero point coordinates distinct', () => {
    const cache = new Map()
    let projectionCount = 0
    const project = () => [projectionCount++, projectionCount]

    resolveCachedSurfacePointProjection(cache, 'entity:17', [0, 2, 3], project)
    resolveCachedSurfacePointProjection(cache, 'entity:17', [-0, 2, 3], project)
    resolveCachedSurfacePointProjection(cache, 'entity:18', [0, 2, 3], project)

    assert.equal(projectionCount, 3)
    assert.equal(cache.size, 3)
})

test('bypasses caching when no caller-owned cache or stable surface key is available', () => {
    let projectionCount = 0
    const project = () => [projectionCount++, projectionCount]

    resolveCachedSurfacePointProjection(null, 'entity:17', [1, 2, 3], project)
    resolveCachedSurfacePointProjection(new Map(), null, [1, 2, 3], project)

    assert.equal(projectionCount, 2)
})
