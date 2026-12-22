import { InterpolationFactorInputs } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/interpolation-factor-inputs.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { PcurveBandMatrix } from '../../../src/mesh/sampler/bspline/projected-pcurves/interpolation-band-matrix.mjs'
import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Reference bucket comparison: the nested Array.prototype.every form the index loops replace.
 * @param {number[][]} retained Stored input snapshots.
 * @param {number[][]} requested Requested inputs.
 * @returns {boolean} Whether all arrays match in length and Object.is value.
 */
function referenceMatches(retained, requested) {
    return retained.every(
        (values, index) =>
            values.length === requested[index].length && values.every((value, offset) => Object.is(value, requested[index][offset]))
    )
}

/**
 * Reference band-system solve: assembles parameters and right-hand sides with spreads and maps.
 * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
 * @param {number} degree Interpolation degree.
 * @param {number[]} knotVector Full interpolation knot vector.
 * @param {number[]} startDerivative Derivative at the first sample.
 * @param {number[]} endDerivative Derivative at the last sample.
 * @returns {number[][]} Control UVs, or an empty list on failure.
 */
function referenceBandSystem(samples, degree, knotVector, startDerivative, endDerivative) {
    if (degree !== 3 || samples.length < 4) {
        return []
    }
    const rowCount = samples.length + 2
    const parameters = [
        samples[0].parameter,
        samples[0].parameter,
        ...samples.slice(1).map((sample) => sample.parameter),
        samples[samples.length - 1].parameter
    ]
    const contactOrders = Array(rowCount).fill(0)
    contactOrders[1] = 1
    contactOrders[rowCount - 2] = 1
    const values = [
        samples[0].uv,
        startDerivative,
        ...samples.slice(1, -1).map((sample) => sample.uv),
        endDerivative,
        samples[samples.length - 1].uv
    ]
    const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(rowCount, degree, knotVector, parameters, contactOrders, degree, degree)
    if (!(matrix.length > 0 && PcurveBandMatrix.factorBandMatrix(matrix, degree, degree))) {
        return []
    }
    const controlUs = PcurveBandMatrix.solveBandSystem(
        matrix,
        degree,
        degree,
        values.map((value) => value[0])
    )
    const controlVs = PcurveBandMatrix.solveBandSystem(
        matrix,
        degree,
        degree,
        values.map((value) => value[1])
    )
    if (
        controlUs.length !== rowCount ||
        controlVs.length !== rowCount ||
        controlUs.some((value) => !Number.isFinite(value)) ||
        controlVs.some((value) => !Number.isFinite(value))
    ) {
        return []
    }
    return controlUs.map((u, controlPointIndex) => [u, controlVs[controlPointIndex]])
}

/**
 * Asserts bit-identical control UVs, including signed zeros.
 * @param {number[][]} actual Control UVs from the importer.
 * @param {number[][]} expected Control UVs from the reference.
 * @returns {void}
 */
function assertSameControlUvs(actual, expected) {
    assert.equal(actual.length, expected.length)
    for (let index = 0; index < expected.length; index += 1) {
        assert.equal(actual[index].length, 2)
        assert.ok(Object.is(actual[index][0], expected[index][0]), `u ${index}`)
        assert.ok(Object.is(actual[index][1], expected[index][1]), `v ${index}`)
    }
}

/**
 * Builds samples with deterministic, non-uniform parameters and UVs.
 * @param {number} count Number of samples.
 * @param {number} seed Variation of spacing and amplitude.
 * @returns {{parameter: number, uv: number[]}[]} Increasing samples.
 */
function makeSamples(count, seed) {
    let parameter = seed % 2 === 0 ? 0 : -1.25
    return Array.from({ length: count }, (_, index) => {
        parameter += 0.05 + ((index * 7 + seed * 3) % 5) * 0.11
        return { parameter, uv: [Math.sin(parameter * (1 + seed * 0.3)) * (seed + 1), Math.cos(parameter * 0.7) - seed * parameter] }
    })
}

test('bucket comparison agrees with the nested every reference for lengths, signed zeros and NaN', () => {
    const cases = [
        [[], []],
        [[[]], [[]]],
        [[[1]], [[1]]],
        [[[1]], [[2]]],
        [[[0]], [[-0]]],
        [[[-0]], [[-0]]],
        [[[NaN]], [[NaN]]],
        [[[1, 2]], [[1]]],
        [[[1]], [[1, 2]]],
        [
            [
                [3, 3, 3],
                [0, 0, 0, 1, 1, 1],
                [0, 0.5, 1],
                [0, 1, 0]
            ],
            [
                [3, 3, 3],
                [0, 0, 0, 1, 1, 1],
                [0, 0.5, 1],
                [0, 1, 0]
            ]
        ],
        [
            [
                [3, 3, 3],
                [0, 0, 0, 1, 1, 1],
                [0, 0.5, 1],
                [0, 1, 0]
            ],
            [
                [3, 3, 3],
                [0, 0, 0, 1, 1, 1],
                [0, 0.5, 1],
                [0, 1, 1]
            ]
        ],
        [
            [
                [3, 3, 3],
                [0, 0, 0, 1, 1, 1],
                [0, 0.5, 1],
                [0, 1, 0]
            ],
            [
                [3, 3, 3],
                [0, 0, 0, 1, 1, 1],
                [-0, 0.5, 1],
                [0, 1, 0]
            ]
        ],
        [
            [[3, 3, 3], [5, 5, 5, 5], [], [0]],
            [[3, 3, 3], [5, 5, 5, 5], [], [0]]
        ],
        [
            [[3, 3, 3], [5, 5, 5, 5], [], [0]],
            [[3, 3, 3], [5, 5, 5], [], [0]]
        ]
    ]
    for (const [retained, requested] of cases) {
        assert.equal(
            InterpolationFactorInputs.matches(retained, requested),
            referenceMatches(retained, requested),
            JSON.stringify([retained, requested])
        )
    }
    assert.equal(InterpolationFactorInputs.matches([[0]], [[-0]]), false)
    assert.equal(InterpolationFactorInputs.matches([[1, 2]], [[1, 2]]), true)
})

test('banded interpolation matches the array-based reference bit for bit', () => {
    for (const count of [4, 5, 9, 33]) {
        for (const seed of [0, 1, 2, 3]) {
            const samples = makeSamples(count, seed)
            if (seed === 3) {
                samples[1].uv = [-0, 0]
                samples[count - 2].uv = [0, -0]
            }
            const knots = PcurveInterpolation.buildInterpolationKnots(
                samples.map((sample) => sample.parameter),
                3
            )
            const start = [1 + seed, -0]
            const end = [-0.5, seed * 0.25]
            const expected = referenceBandSystem(samples, 3, knots.slice(), start, end)
            assert.equal(expected.length, count + 2)
            assertSameControlUvs(PcurveInterpolation.interpolateUvsWithBandSystem(samples, 3, knots.slice(), start, end), expected)
            PcurveCache.withScope(() => {
                assertSameControlUvs(
                    PcurveInterpolation.interpolateUvsWithBandSystem(samples, 3, knots.slice(), start, end),
                    expected
                )
                assertSameControlUvs(
                    PcurveInterpolation.interpolateUvsWithBandSystem(samples, 3, knots.slice(), start, end),
                    expected
                )
            })
        }
    }
})

test('band-system interpolation keeps the reference failures and leaves its inputs untouched', () => {
    const samples = makeSamples(6, 1)
    const knots = PcurveInterpolation.buildInterpolationKnots(
        samples.map((sample) => sample.parameter),
        3
    )
    const snapshot = structuredClone(samples)
    assert.deepStrictEqual(PcurveInterpolation.interpolateUvsWithBandSystem(samples.slice(0, 3), 3, knots, [1, 0], [1, 0]), [])
    assert.deepStrictEqual(PcurveInterpolation.interpolateUvsWithBandSystem(samples, 2, knots, [1, 0], [1, 0]), [])
    const repeated = samples.map((sample) => ({ parameter: 2, uv: sample.uv }))
    for (const [input, start, end] of [
        [repeated, [1, 0], [1, 0]],
        [samples, [NaN, 0], [1, 0]],
        [samples, [1, 0], [0, Infinity]],
        [samples.map((sample, index) => (index === 2 ? { parameter: sample.parameter, uv: [NaN, 1] } : sample)), [1, 0], [1, 0]],
        [samples.map((sample, index) => (index === 5 ? { parameter: sample.parameter, uv: [1, -Infinity] } : sample)), [1, 0], [1, 0]]
    ]) {
        const expected = referenceBandSystem(input, 3, knots, start, end)
        assertSameControlUvs(PcurveInterpolation.interpolateUvsWithBandSystem(input, 3, knots, start, end), expected)
    }
    assert.deepStrictEqual(referenceBandSystem(samples, 3, knots, [NaN, 0], [1, 0]), [])
    assert.deepStrictEqual(samples, snapshot)
    const first = PcurveInterpolation.interpolateUvsWithBandSystem(samples, 3, knots, [1, 0], [1, 0])
    const second = PcurveInterpolation.interpolateUvsWithBandSystem(samples, 3, knots, [1, 0], [1, 0])
    first[0][0] = 99
    assert.notEqual(second[0], first[0])
    assertSameControlUvs(second, referenceBandSystem(samples, 3, knots, [1, 0], [1, 0]))
})
