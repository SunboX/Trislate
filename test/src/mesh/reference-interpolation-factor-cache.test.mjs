import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Builds varied smooth pcurve samples with a fixed interpolation domain. */
function makeSamples(offset = 0) {
    return Array.from({ length: 12 }, (_, index) => {
        const parameter = index / 11
        return { parameter, uv: [Math.sin(parameter * 1.7) + offset, Math.cos(parameter * 0.9) - offset * parameter] }
    })
}

test('reused interpolation factors preserve private outputs and observe changed right-hand sides and knots', () => {
    const curve = { domain: [0, 1] }
    const firstSamples = makeSamples()
    const changedUvs = makeSamples(0.25)
    const changedKnots = makeSamples()
    changedKnots[4].parameter += 0.015625
    const expected = [firstSamples, changedUvs, changedKnots].map((samples) =>
        PcurveInterpolation.buildInterpolatedFromSamples(curve, samples)
    )
    PcurveCache.withScope(() => {
        const first = PcurveInterpolation.buildInterpolatedFromSamples(curve, firstSamples)
        assert.deepStrictEqual(first, expected[0])
        const second = PcurveInterpolation.buildInterpolatedFromSamples(curve, firstSamples)
        assert.deepStrictEqual(second, expected[0])
        first.controlPoints[0][0] += 100
        assert.deepStrictEqual(PcurveInterpolation.buildInterpolatedFromSamples(curve, firstSamples), expected[0])
        assert.deepStrictEqual(PcurveInterpolation.buildInterpolatedFromSamples(curve, changedUvs), expected[1])
        assert.deepStrictEqual(PcurveInterpolation.buildInterpolatedFromSamples(curve, changedKnots), expected[2])
    })
    PcurveCache.withScope(() => {
        assert.deepStrictEqual(PcurveInterpolation.buildInterpolatedFromSamples(curve, firstSamples), expected[0])
    })
})

test('externally supplied interpolation knots retain accessor behavior within an operation', () => {
    const samples = makeSamples()
    const parameters = samples.map((sample) => sample.parameter)
    const referenceKnots = PcurveInterpolation.buildInterpolationKnots(parameters, 3)
    /** Counts reads from an externally supplied knot vector. */
    function observedKnots(reads) {
        const knots = referenceKnots.slice()
        Object.defineProperty(knots, 5, {
            get() {
                reads.push(5)
                return referenceKnots[5]
            },
            configurable: true,
            enumerable: true
        })
        return knots
    }
    const referenceReads = []
    const expected = PcurveInterpolation.interpolateUvsWithBandSystem(
        samples,
        3,
        observedKnots(referenceReads),
        [1, 0],
        [1, 0]
    )
    const cachedReads = []
    PcurveCache.withScope(() => {
        const actual = PcurveInterpolation.interpolateUvsWithBandSystem(
            samples,
            3,
            observedKnots(cachedReads),
            [1, 0],
            [1, 0]
        )
        assert.deepStrictEqual(actual, expected)
    })
    assert.ok(referenceReads.length > 0)
    assert.deepStrictEqual(cachedReads, referenceReads)
})

test('interpolation retains signed-zero parameter arithmetic across reused factors', () => {
    const positive = makeSamples()
    const negative = makeSamples()
    negative[0].parameter = -0
    const curve = { domain: [-0, 1] }
    const expectedPositive = PcurveInterpolation.buildInterpolatedFromSamples(curve, positive)
    const expectedNegative = PcurveInterpolation.buildInterpolatedFromSamples(curve, negative)
    PcurveCache.withScope(() => {
        assert.deepStrictEqual(PcurveInterpolation.buildInterpolatedFromSamples(curve, positive), expectedPositive)
        assert.deepStrictEqual(PcurveInterpolation.buildInterpolatedFromSamples(curve, negative), expectedNegative)
        assert.deepStrictEqual(PcurveInterpolation.buildInterpolatedFromSamples(curve, positive), expectedPositive)
    })
})

test('singular interpolation basis returns an empty result without a fabricated solution', () => {
    const samples = [0, 1, 2, 3].map((parameter) => ({ parameter, uv: [parameter, parameter * parameter] }))
    const run = () => PcurveInterpolation.interpolateUvsWithBandSystem(samples, 3, Array(10).fill(0), [1, 0], [1, 0])
    assert.deepStrictEqual(run(), [])
    assert.deepStrictEqual(PcurveCache.withScope(run), [])
})

test('interpolation factor cache verifies colliding numeric inputs before reuse', () => {
    const knots = [0, 0, 0, 1, 1, 1]
    const orders = [0, 0, 0]
    // These distinct parameter sets share a bucket with the current hash.
    const values = [655.0309278350516, 2183.4742268041236]
    let created = 0
    PcurveCache.withScope(() => {
        const evaluate = (value) =>
            PcurveCache.resolveInterpolationFactor(3, knots, [0, value, 1], orders, 3, 3, () => {
                created += 1
                return [[value]]
            })
        assert.deepStrictEqual(evaluate(values[0]), [[values[0]]])
        assert.deepStrictEqual(evaluate(values[1]), [[values[1]]])
        assert.deepStrictEqual(evaluate(values[0]), [[values[0]]])
        assert.deepStrictEqual(evaluate(values[1]), [[values[1]]])
        assert.equal(created, 2)
    })
})
