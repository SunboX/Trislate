import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Builds varied smooth supports and trims without model-derived coefficients. */
function geometry(rational, curved) {
    return {
        surface: {
            type: 'bspline_surface', uDegree: 2, vDegree: 2, uDomain: [0, 1], vDomain: [0, 1],
            uKnotVector: [0, 0, 0, 1, 1, 1], vKnotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: Array.from({ length: 3 }, (_, u) =>
                Array.from({ length: 3 }, (_, v) => [u / 2, v / 2, (u === 2 ? 0.1 : 0) + (v === 2 ? 0.2 : 0)])
            ),
            weights: rational ? [[1, 1.3, 1], [1.2, 1, 1.1], [1, 1.2, 1]] : null
        },
        curve: {
            type: 'bspline_curve', degree: 2, domain: [0, 1], knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: [[0, 0, 0], [curved ? 0.57 : 0.5, 0.5, 0], [1, 1, 0.3]], weights: null
        }
    }
}

for (const rational of [false, true]) {
    for (const curved of [false, true]) {
        test(`reference replay defaults preserve every pcurve property: rational=${rational}, curved=${curved}`, () => {
            const { curve, surface } = geometry(rational, curved)
            const variants = []
            for (const reverseProjectionWalk of [undefined, null, false]) {
                for (const endpointProjectionSeeds of [undefined, null, [null, null]]) {
                    for (const endpointProjectionCache of [undefined, null, []]) {
                        variants.push({ modelPrecision: 1e-7, reverseProjectionWalk, endpointProjectionSeeds, endpointProjectionCache })
                    }
                }
            }
            const expected = variants.map((options) => PcurveApproximation.build(curve, surface, options))
            for (const value of expected) {
                assert.deepEqual(Object.getOwnPropertyDescriptors(value), Object.getOwnPropertyDescriptors(expected[0]))
            }
            PcurveCache.withScope(() => {
                for (let repeat = 0; repeat < 2; repeat += 1) {
                    for (const [index, options] of variants.entries()) {
                        const value = PcurveApproximation.build(curve, surface, options)
                        assert.deepEqual(Object.getOwnPropertyDescriptors(value), Object.getOwnPropertyDescriptors(expected[index]))
                        value.controlPoints[0].fill(123)
                    }
                }
            })
        })
    }
}

test('equivalent empty replay states retain the generated pcurve', () => {
    const { curve, surface } = geometry(false, false)
    let builds = 0
    /** Counts construction with coefficients independent of diagnostic state. */
    const generate = () => {
        builds += 1
        return { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0], domain: [0, 1] }
    }
    PcurveCache.withScope(() => {
        for (const options of [
            {},
            { reverseProjectionWalk: false },
            { reverseProjectionWalk: null },
            { endpointProjectionSeeds: [null, null] },
            { endpointProjectionSeeds: null },
            { endpointProjectionCache: [] },
            { endpointProjectionCache: null }
        ]) PcurveCache.resolveBsplinePcurve(curve, surface, options, generate)
        assert.equal(builds, 1)
    })
})
