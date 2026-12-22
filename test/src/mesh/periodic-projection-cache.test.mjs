import assert from 'node:assert/strict'
import test from 'node:test'
import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { ProjectionCurveSamples } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-curve-samples.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'

test('periodic line fitting interior hits select the same pcurve period before and after projection reuse', () => {
    // A diagonal on the first side of a square prism. Its U coordinate is the source Y, modulo four.
    const curve = {
        type: 'bspline_curve',
        degree: 1,
        domain: [0, 1],
        knots: [0, 1],
        multiplicities: [2, 2],
        knotVector: [0, 0, 1, 1],
        controlPoints: [
            [0.9, 0.1, 0.1],
            [0.1, 0.9, 0.9]
        ]
    }
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uKnots: [0, 1, 2, 3, 4],
        uMultiplicities: [1, 1, 1, 1, 1],
        uKnotVector: [-1, 0, 1, 2, 3, 4, 5],
        uDomain: [0, 4],
        uPeriodic: true,
        vKnots: [0, 1],
        vMultiplicities: [2, 2],
        vKnotVector: [0, 0, 1, 1],
        vDomain: [0, 1],
        controlPoints: [
            [1, 0],
            [0, 1],
            [-1, 0],
            [0, -1]
        ].map(([x, y]) => [
            [x, y, 0],
            [x, y, 1]
        ])
    }
    const step = 1 / (ProjectionCurveSamples.resolveOrderedSampleCount(curve) - 1)
    for (const parameter of [step, 1 - step]) {
        const point = BsplineCurve.evaluateParametricPosition(curve, parameter)
        const shifted = { point, uv: [point[1] + 4, point[2]] }
        const original = { point, uv: [point[1], point[2]] }
        const inputs = [[], [shifted], [original, shifted], [shifted, original]].map((endpointProjectionCache) => ({
            modelPrecision: 1e-7,
            endpointProjectionCache
        }))
        const expected = inputs.map((options) => PcurveApproximation.build(curve, surface, options))
        PcurveCache.withScope(() => {
            for (const [index, options] of inputs.entries()) {
                const actual = PcurveApproximation.build(curve, surface, options)
                assert.deepEqual(actual, expected[index])
                assert.deepEqual(actual.endpointLineProjectionState, expected[index].endpointLineProjectionState)
                // Line fitting uses the first matching entry at each probe, including the two interior ones.
                const shift = options.endpointProjectionCache[0] === shifted ? 4 : 0
                assert.ok(Math.abs(actual.controlPoints[0][0] - (0.1 + shift)) < 1e-12)
                assert.ok(Math.abs(actual.controlPoints.at(-1)[0] - (0.9 + shift)) < 1e-12)
            }
        })
    }
})
