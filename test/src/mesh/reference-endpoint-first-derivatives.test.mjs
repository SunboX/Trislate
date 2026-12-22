import { ConeRange } from '../../../src/mesh/sampler/bands/conical/cone-range.mjs'
import { AnalyticCurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-derivative-workspace.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { checkProjectedEndpointLineSamples } from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/line-check.mjs'

// The expected values were recorded by the compiled reference build.
// Inputs are synthetic rigid frames and analytic primitives, with no imported CAD data.

/**
 * Restores signed binary64 zeros retained by the compiled-reference fixture transport.
 * @param {string} key JSON field name supplied by the parser.
 * @param {unknown} value Encoded field value from the trace.
 * @returns {unknown} The original field or a negative zero in place of its marker.
 */
function restoreReferenceNumber(key, value) {
    return value === '__negative_zero__' ? -0 : value
}

const reference = JSON.parse(
    readFileSync(new URL('../helpers/reference-analytic-projection-states.json', import.meta.url), 'utf8'),
    restoreReferenceNumber
)

test('cone positions retain the slant terms across interleaved derivative evaluations', () => {
    const state = AnalyticCurveEvaluation.createWorkspace()
    const retained = []
    for (const { surface, samples } of reference.states) {
        for (const expected of samples) {
            AnalyticCurveEvaluation.d1(surface, ...expected.uv, state)
            assert.deepEqual(state.firstV, expected.firstV)
            if (surface.type === 'cone') {
                const point = ConeRange.evaluatePoint(surface, expected.uv)
                retained.push([point, expected.d0Point])
            }
        }
    }
    assert.ok(retained.length > 1)
    for (const [actual, expected] of retained) {
        assert.deepEqual(actual, expected)
    }
})

for (const type of ['plane', 'cylinder', 'cone', 'sphere', 'torus']) {
    test(`${type} positions and first derivatives preserve exact coefficients under cancellation`, () => {
        const state = AnalyticCurveEvaluation.createWorkspace()
        for (const { surface, samples } of reference.states.filter((entry) => entry.surface.type === type)) {
            for (const expected of samples) {
                assert.equal(AnalyticCurveEvaluation.d1(surface, ...expected.uv, state), state)
                for (const key of ['point', 'firstU', 'firstV']) assert.deepEqual(state[key], expected[key])
                AnalyticCurveEvaluation.d0(surface, ...expected.uv, state)
                assert.deepEqual(state.point, expected.d0Point)
            }
        }
    })
}

test('analytic first derivative workspaces retain caller ownership across reuse without mutating geometry', () => {
    const surface = structuredClone(reference.states.find((entry) => entry.surface.type === 'cylinder').surface)
    const original = structuredClone(surface)
    const first = AnalyticCurveEvaluation.createWorkspace()
    const other = AnalyticCurveEvaluation.createWorkspace()
    const arrays = [first.point, first.firstU, first.firstV]
    AnalyticCurveEvaluation.d1(surface, 0.13, 0.23, first)
    const saved = structuredClone(first)
    other.point.fill(Infinity)
    other.firstU.fill(Infinity)
    other.firstV.fill(Infinity)
    assert.deepEqual(first, saved)
    for (const u of [-0, 0, 0.73, Math.PI]) AnalyticCurveEvaluation.d1(surface, u, 1.7, first)
    assert.deepEqual(surface, original)
    for (const [index, field] of ['point', 'firstU', 'firstV'].entries()) assert.equal(first[field], arrays[index])
})

test('analytic endpoint checks preserve normal-line and singularity decisions', () => {
    for (const { surface, firstUv, lastUv, parameters, points, precision, expected } of reference.lines) {
        const actual = checkProjectedEndpointLineSamples(
            surface,
            firstUv,
            lastUv,
            parameters.map((parameter, index) => ({ parameter, point: points[index] })),
            { modelPrecision: precision, slantParameters: true }
        )
        assert.deepEqual(actual, expected, surface.type)
    }
})

test('chord diagnostics retain normal-line rejection and singular-normal distance fallback', () => {
    const frame = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    const samples = [0, 1, 2].map((parameter) => ({ parameter, point: [parameter + 0.25, 0, 0.5] }))
    assert.deepEqual(
        checkProjectedEndpointLineSamples({ type: 'plane', ...frame }, [0, 0], [2, 0], samples, { modelPrecision: 0.125 }),
        { accepted: false, isRegular: true, maximumNormalLineDistance: 0.25, maximumPointDeviation: Math.sqrt(0.3125) }
    )
    const singular = [0, 1, 2].map((parameter) => ({ parameter, point: [0.5, 0, parameter] }))
    assert.deepEqual(
        checkProjectedEndpointLineSamples({ type: 'cylinder', ...frame, radius: 0 }, [0, 0], [0, 2], singular, {
            modelPrecision: 0.125
        }),
        { accepted: true, isRegular: false, maximumNormalLineDistance: 0, maximumPointDeviation: 0.5 }
    )
})
