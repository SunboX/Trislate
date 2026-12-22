import { EndpointCacheDependencies } from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/cache-dependencies.mjs'
import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createExactDataKey } from '../../../src/runtime/exact-data-key.mjs'

/** Builds a trimmed diagonal on an asymmetric quadratic support. */
function geometry() {
    return {
        curve: {
            type: 'bspline_curve',
            degree: 2,
            domain: [0.1, 0.9],
            weights: null,
            knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: [
                [0, 0, 0],
                [0.5, 0.5, 0],
                [1, 1, 0.3]
            ]
        },
        surface: {
            type: 'bspline_surface',
            uDegree: 2,
            vDegree: 2,
            uDomain: [0, 1],
            vDomain: [0, 1],
            weights: null,
            uKnotVector: [0, 0, 0, 1, 1, 1],
            vKnotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: Array.from({ length: 3 }, (_, u) =>
                Array.from({ length: 3 }, (_, v) => [u / 2, v / 2, (u === 2 ? 0.1 : 0) + (v === 2 ? 0.2 : 0)])
            )
        }
    }
}

test('endpoint dependencies preserve strict lookup boundaries, first-match order and signed-zero hints', () => {
    const point = [2, 3, 5]
    const cached = { point, uv: [-0, 0.25] }
    const { reads } = EndpointCacheDependencies.collectCacheReads(() => {
        EndpointCacheDependencies.recordCacheRead(point, 1, cached, 0, [0.13, 0.25])
        return {}
    })
    cached.uv[0] = 999
    assert.equal(EndpointCacheDependencies.matchesCacheReads(reads, [{ point: [2, 3, 5], uv: [-0, 0.25] }], [null, null]), true)
    assert.equal(EndpointCacheDependencies.matchesCacheReads(reads, [], [[-0, 0.25], null]), true)
    assert.equal(EndpointCacheDependencies.matchesCacheReads(reads, [], [[0, 0.25], null]), false)
    assert.equal(EndpointCacheDependencies.matchesCacheReads(reads, [], [[-0, 0.25 + Number.EPSILON], null]), false)
    const wanted = { point: [2, 3, 5], uv: [-0, 0.25] }
    const other = { point: [2, 3, 5], uv: [0.7, 0.8] }
    assert.equal(EndpointCacheDependencies.matchesCacheReads(reads, [wanted, other], [null, null]), true)
    assert.equal(EndpointCacheDependencies.matchesCacheReads(reads, [other, wanted], [null, null]), false)
    assert.equal(EndpointCacheDependencies.matchesCacheReads(reads, [{ point: [3, 3, 5], uv: [-0, 0.25] }], [null, null]), false)
    assert.equal(EndpointCacheDependencies.matchesCacheReads(reads, [{ point: [3 - 2 * Number.EPSILON, 3, 5], uv: [-0, 0.25] }], [null, null]), true)
})

test('nested and throwing construction scopes isolate their dependency reads', () => {
    const outer = EndpointCacheDependencies.collectCacheReads(() => {
        EndpointCacheDependencies.recordCacheRead([0, 1, 2], 1e-14, null, 0, null)
        const inner = EndpointCacheDependencies.collectCacheReads(() => {
            EndpointCacheDependencies.recordCacheRead([3, 4, 5], 1e-14, null, 1, null)
            return {}
        })
        assert.equal(inner.reads.length, 1)
        assert.throws(
            () =>
                EndpointCacheDependencies.collectCacheReads(() => {
                    throw new Error('projection failed')
                }),
            /projection failed/
        )
        EndpointCacheDependencies.recordCacheRead([6, 7, 8], 1e-14, null, 1, null)
        return {}
    })
    assert.equal(outer.reads.length, 2)
    assert.deepEqual(
        outer.reads.map((read) => read.point),
        [
            [0, 1, 2],
            [6, 7, 8]
        ]
    )
    EndpointCacheDependencies.recordCacheRead([9, 10, 11], 1e-14, null, 0, null)
    assert.deepEqual(EndpointCacheDependencies.collectCacheReads(() => null).reads, [])
    assert.equal(
        EndpointCacheDependencies.collectCacheReads(() => {
            EndpointCacheDependencies.recordCacheRead([0, 1, 2], 1, { uv: [NaN, 0] }, 0, null)
            return {}
        }).reads,
        null
    )
    assert.equal(
        EndpointCacheDependencies.collectCacheReads(() => {
            EndpointCacheDependencies.recordCacheRead([0, 1, 2], 1, { uv: new Array(2) }, 0, null)
            return {}
        }).reads,
        null
    )
})

test('generated pcurves retain all exact coefficients and hidden probes across equivalent and changed hints', () => {
    const { curve, surface } = geometry()
    for (const lengthUnitScale of [1, 0.1, 25.4]) {
        for (const reverseProjectionWalk of [false, true]) {
            const base = { lengthUnitScale, reverseProjectionWalk, modelPrecision: 1e-7 }
            const ordinary = PcurveApproximation.build(curve, surface, base)
            const seed = ordinary.endpointLineProjectionState.probes[0].slice()
            const working = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, surface, base)
            const point = BsplineCurve.evaluateParametricPosition(working.curve, curve.domain[0])
            const same = { point, uv: seed.slice() }
            const changed = { point, uv: [seed[0] + 0.013, seed[1] - 0.017] }
            const unrelated = { point: point.map((value) => value + 100), uv: [0.37, 0.81] }
            const options = [[], [unrelated], [same], [unrelated, same], [changed, same], [same, changed]].map(
                (endpointProjectionCache) => ({ ...base, endpointProjectionSeeds: [seed, null], endpointProjectionCache })
            )
            const expected = options.map((input) =>
                createExactDataKey(PcurveApproximation.build(curve, surface, input))
            )
            PcurveCache.withScope(() => {
                for (const [index, input] of options.entries()) {
                    const actual = PcurveApproximation.build(curve, surface, input)
                    assert.equal(createExactDataKey(actual), expected[index])
                    actual.endpointLineProjectionState.probes[0].fill(1234)
                    if (actual.controlPoints) actual.controlPoints[0].fill(1234)
                    else actual.origin.fill(1234)
                    assert.equal(
                        createExactDataKey(PcurveApproximation.build(curve, surface, input)),
                        expected[index]
                    )
                }
            })
        }
    }
})
