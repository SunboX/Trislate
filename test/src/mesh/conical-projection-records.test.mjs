import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import { ConeEndpointPcurve } from '../../../src/mesh/sampler/cone/generated-endpoint-pcurve.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'

const CONE = { type: 'cone', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 3.7, semiAngle: 0.37 }
const SLOPE = Math.tan(CONE.semiAngle)

/**
 * Builds a cubic trim on or beside the cone.
 * @param {number[][]} controlPoints Four poles.
 * @returns {object} B-spline descriptor over [0, 1].
 */
function createCurve(controlPoints) {
    return {
        type: 'bspline_curve',
        degree: 3,
        domain: [0, 1],
        knots: [0, 1],
        multiplicities: [4, 4],
        knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints,
        weights: null
    }
}

const CURVES = {
    ordinary: createCurve([
        [3.7, 0, 0],
        [3.3, 2.1, 0.7],
        [2.4, 3.8, 1.4],
        [0.5, 4.2, 2.1]
    ]),
    seam: createCurve([
        [3.6, -0.9, 0],
        [3.9, -0.3, 0.3],
        [4, 0.4, 0.6],
        [3.8, 1.2, 0.9]
    ]),
    apex: createCurve([
        [0, 0, -3.7 / SLOPE],
        [0.6, 0.1, -2 / SLOPE],
        [1.5, 1.1, -1 / SLOPE],
        [1.7, 2.4, -0.8 / SLOPE]
    ]),
    chord: createCurve([0, 1, 2, 3].map((index) => [3.7 + 0.2 * index, 0, (0.2 * index) / SLOPE]))
}

/**
 * Creates a repeatable generator of numbers in [0, 1).
 * @param {number} state Integer start value.
 * @returns {function(): number} Next pseudo-random number.
 */
function createRandom(state) {
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

/**
 * Chooses neighbouring endpoints in several periods, including their limits and signed zeros.
 * @param {function(): number} random Pseudo-random source.
 * @returns {(number[]|null)[]|undefined} Starting and ending hints.
 */
function createSeeds(random) {
    if (random() < 0.15) {
        return undefined
    }
    return [0, 1].map(() => {
        if (random() < 0.35) {
            return null
        }
        const turn = 2 * Math.PI * (Math.floor(7 * random()) - 3)
        return [random() < 0.2 ? turn : random() < 0.1 ? -0 : turn + 2 * Math.PI * random(), 5 * random() - 2]
    })
}

for (const [name, curve] of Object.entries(CURVES)) {
    for (const lengthUnitScale of [1, 1 / 25.4]) {
        test(`repeated conical projections equal an unshared one for the ${name} trim at scale ${lengthUnitScale}`, (t) => {
            const projections = t.mock.method(ConeEndpointPcurve, 'preparePcurve')
            const random = createRandom(17)
            const visits = Array.from({ length: 300 }, () => ({
                lengthUnitScale,
                modelPrecision: random() < 0.7 ? 1e-7 : 1e-4,
                endpointProjectionSeeds: createSeeds(random)
            }))
            const expected = visits.map((options) => AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, CONE, options))
            assert.equal(expected[0].degree === 3, name !== 'chord')
            projections.mock.resetCalls()
            PcurveCache.withScope(() => {
                for (const [index, options] of visits.entries()) {
                    const actual = AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, CONE, options)
                    assert.deepEqual(actual, expected[index])
                    assert.deepEqual(Object.getOwnPropertyDescriptors(actual), Object.getOwnPropertyDescriptors(expected[index]))
                    // Every reader owns its coefficients, whether it projected the curve or repeated it.
                    for (const pcurve of [actual, actual.workingUnitPcurve]) {
                        pcurve.controlPoints[0][0] += 5
                        pcurve.domain.fill(-3)
                    }
                }
            })
            const distinct = new Set(expected.map((pcurve) => JSON.stringify(pcurve))).size
            assert.ok(projections.mock.callCount() >= distinct)
            assert.ok(projections.mock.callCount() < visits.length / 3, `${projections.mock.callCount()} builds, ${distinct} results`)
        })
    }
}

test('a transferred cone reuses only complete chords that satisfy the current working tolerance', (t) => {
    const projections = t.mock.method(ConeEndpointPcurve, 'preparePcurve')
    const curve = structuredClone(CURVES.chord)
    // Move one interior pole tangentially to make the maximum distance finite and nonzero.
    curve.controlPoints[1][1] = 0.0001
    for (const lengthUnitScale of [1, 25.4, 1 / 25.4]) {
        const capture = { probes: null }
        ConeEndpointPcurve.preparePcurve(curve, CONE, { lengthUnitScale, modelPrecision: 0.01 }, curve.domain, capture)
        const threshold = capture.chordDistance / lengthUnitScale
        assert.ok(threshold > 1e-7 && threshold < 0.001)
        const visits = [
            [0.01, 1],
            [0.001, 0],
            [threshold / 2, 1],
            [threshold * 0.75, 1],
            // A working tolerance above one resets to the linear tolerance when fitting a line.
            [2 / lengthUnitScale, 1],
            [threshold * 2, 0]
        ]
        if (lengthUnitScale === 1) {
            visits.push([threshold, 0], [threshold * (1 - Number.EPSILON), 1])
        }
        const expected = visits.map(([modelPrecision]) =>
            AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, CONE, { lengthUnitScale, modelPrecision })
        )
        assert.equal(expected[0].degree, 1)
        assert.equal(expected[2].degree, 3)
        StepMeshingScope.withPrivateStepMeshingInputs(() =>
            PcurveCache.withScope(() => {
                for (const [index, [modelPrecision, builds]] of visits.entries()) {
                    projections.mock.resetCalls()
                    const actual = AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, CONE, { lengthUnitScale, modelPrecision })
                    assert.deepEqual(actual, expected[index])
                    assert.equal(projections.mock.callCount(), builds)
                    actual.controlPoints[0][0] += 1
                    actual.workingUnitPcurve.controlPoints[0][0] += 1
                }
            })
        )
    }
})

test('hints that select the same period share one conical fit and other inputs do not', (t) => {
    const fits = t.mock.method(PcurveInterpolation, 'buildInterpolatedFromSamples')
    const base = { lengthUnitScale: 1, modelPrecision: 1e-7 }
    PcurveCache.withScope(() => {
        for (const [builds, options, curve] of [
            [1, base],
            [0, base],
            [0, { ...base, endpointProjectionSeeds: [null, null] }],
            [1, { ...base, endpointProjectionSeeds: [[0.5, 1], null] }],
            [0, { ...base, endpointProjectionSeeds: [[0.9, -0], null] }],
            [1, { ...base, endpointProjectionSeeds: [[0.5 + 4 * Math.PI, 1], null] }],
            [0, { ...base, endpointProjectionCache: [{ point: [3.7, 0, 0], uv: [9, 9] }] }],
            [1, { ...base, modelPrecision: 1e-6 }],
            [1, { ...base, lengthUnitScale: 2 }],
            [1, { ...base, workingCurveDomain: [0.1, 0.9] }],
            [1, base, { ...CURVES.ordinary, domain: [0, 0.75] }],
            [0, { modelPrecision: 3, repairPrecision: 1e-7, lengthUnitScale: 1 }],
            [0, base]
        ]) {
            const before = fits.mock.callCount()
            AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(
                structuredClone(curve ?? CURVES.ordinary),
                structuredClone(CONE),
                options
            )
            assert.equal(fits.mock.callCount() - before, builds, JSON.stringify(options))
        }
        const observed = { ...base, onProgress() {} }
        const before = fits.mock.callCount()
        AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(CURVES.ordinary, CONE, observed)
        AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(CURVES.ordinary, CONE, observed)
        assert.equal(fits.mock.callCount(), before + 2)
        const expected = AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(CURVES.ordinary, CONE, base)
        assert.ok(PcurveCache.getPreparedTransferStorage().set(Symbol(), {}, 64 * 1024 * 1024))
        const evicted = fits.mock.callCount()
        assert.deepEqual(AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(CURVES.ordinary, CONE, base), expected)
        assert.deepEqual(AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(CURVES.ordinary, CONE, base), expected)
        assert.equal(fits.mock.callCount(), evicted + 1)
    })
})
