import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { PcurveProjectionWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/interpolation-band-matrix.mjs'

/**
 * Builds a biquadratic single-span patch with a central bump.
 * @returns {object} B-spline surface descriptor.
 */
function buildSurface() {
    const controlPoints = []
    for (let uIndex = 0; uIndex < 3; uIndex += 1) {
        const row = []
        for (let vIndex = 0; vIndex < 3; vIndex += 1) {
            row.push([uIndex * 2, vIndex * 3, uIndex === 1 && vIndex === 1 ? 1.5 : 0.1 * uIndex - 0.2 * vIndex])
        }
        controlPoints.push(row)
    }
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [3, 3],
        vMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints
    }
}

/**
 * Builds a quadratic curve running obliquely above the patch interior.
 * @returns {object} B-spline curve descriptor.
 */
function buildCurve() {
    return {
        type: 'bspline_curve',
        degree: 2,
        domain: [0, 1],
        knots: [0, 1],
        multiplicities: [3, 3],
        knotVector: [0, 0, 0, 1, 1, 1],
        controlPoints: [
            [0.6, 0.9, 0.2],
            [2.4, 2.2, 0.9],
            [3.3, 5.1, 0.1]
        ]
    }
}

/**
 * Runs the dense walk with or without the replay diagnostics enabled.
 * @param {boolean} debug Whether the replay diagnostic variable is set during the walk.
 * @param {object} options Projection options.
 * @returns {{parameter: number, uv: number[]}[]} Walk samples with their diagnostic side tables.
 */
function sampleWalk(debug, options) {
    const original = process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
    try {
        if (debug) {
            process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = '*'
        } else {
            delete process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
        }
        return BsplinePcurveWalk.sampleExactProjectedPcurveUvs(buildCurve(), buildSurface(), options)
    } finally {
        if (original === undefined) {
            delete process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
        } else {
            process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = original
        }
    }
}

for (const reverseProjectionWalk of [false, true]) {
    test(`dense walk keeps sample records and replay diagnostics, reverse=${reverseProjectionWalk}`, () => {
        const options = { modelPrecision: 1e-7, reverseProjectionWalk }
        const plain = sampleWalk(false, options)
        const repeated = sampleWalk(false, options)
        const traced = sampleWalk(true, options)

        assert.ok(plain.length >= 23)
        assert.equal(traced.length, plain.length)
        assert.equal(plain.debugWalkStates, undefined)
        assert.equal(plain.debugProjectionCalls, undefined)
        for (let index = 0; index < plain.length; index += 1) {
            // Without diagnostics a record carries the parameter and its UV, in this order, and nothing else.
            assert.deepStrictEqual(Object.keys(plain[index]), ['parameter', 'uv'])
            assert.deepStrictEqual(Object.keys(traced[index]), ['parameter', 'uv', 'point'])
            assert.ok(Object.is(traced[index].parameter, plain[index].parameter))
            assert.deepStrictEqual(traced[index].uv, plain[index].uv)
            assert.deepStrictEqual(repeated[index], plain[index])
            assert.equal(traced[index].point.length, 3)
            assert.ok(traced[index].uv.every(Number.isFinite))
        }
        assert.ok(plain[0].parameter < plain[plain.length - 1].parameter)

        const states = traced.debugWalkStates
        assert.equal(states.length, traced.length)
        assert.ok(Array.isArray(traced.debugProjectionCalls))
        const visited = states.map((state) => state.sampleIndex)
        const expectedOrder = Array.from({ length: traced.length }, (_, index) =>
            reverseProjectionWalk ? traced.length - index - 1 : index
        )
        assert.deepStrictEqual(visited, expectedOrder)

        // The first station has no incoming seed; every later one receives 2 * current - previous.
        assert.equal(states[0].incomingSeedUv, null)
        for (let walkIndex = 1; walkIndex < states.length; walkIndex += 1) {
            const expected = PcurveProjectionWalk.projectContinuationUv(
                states[walkIndex - 2]?.resolvedUv ?? null,
                states[walkIndex - 1].resolvedUv
            )
            assert.deepStrictEqual(states[walkIndex].incomingSeedUv, expected)
            assert.ok(Number.isFinite(states[walkIndex].maxPrecision))
            assert.ok(Number.isFinite(states[walkIndex].projectionGap))
        }
        // Diagnostic seeds are copies: no two states and no sample share an array with them.
        const seen = new Set(traced.map((sample) => sample.uv))
        for (const state of states) {
            if (state.incomingSeedUv !== null) {
                assert.equal(seen.has(state.incomingSeedUv), false)
                seen.add(state.incomingSeedUv)
            }
            assert.equal(seen.has(state.resolvedUv), false)
            seen.add(state.resolvedUv)
        }
        // Interior stations use the continuation precision, endpoints the tighter endpoint precision.
        const interior = states.filter((state) => state.sampleIndex !== 0 && state.sampleIndex !== traced.length - 1)
        assert.ok(interior.every((state) => state.maxPrecision >= 1e-7))
    })
}
