import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateBsplineIsoLattice } from '../../../src/brep/surfaces/bspline/projection/surface-projection-resolution.mjs'

/** Builds unequal tensor knot spans with independent degrees and optional rational/periodic axes. */
function surfaceFor(uDegree, vDegree, rational, periodic) {
    /** Builds the fixed-axis knot representation for this synthetic support. */
    const knots = (degree) =>
        periodic
            ? Array.from({ length: 2 * degree + 5 }, (_, index) => index - degree)
            : [...new Array(degree + 1).fill(-0.7), -0.13, 0.42, ...new Array(degree + 1).fill(1.3)]
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uKnotVector: knots(uDegree),
        vKnotVector: knots(vDegree),
        uDomain: periodic ? [0, 4] : [-0.7, 1.3],
        vDomain: periodic ? [0, 4] : [-0.7, 1.3],
        uPeriodic: periodic,
        vPeriodic: periodic,
        controlPoints: Array.from({ length: uDegree + 3 }, (_, u) =>
            Array.from({ length: vDegree + 3 }, (_, v) => [u * 0.73, v * 1.13, Math.sin(u * 0.9 + v * 0.7)])
        ),
        weights: rational
            ? Array.from({ length: uDegree + 3 }, (_, u) => Array.from({ length: vDegree + 3 }, (_, v) => 0.7 + (u + v) * 0.13))
            : null
    }
}

/** Extracts independent scalar curves as a bitwise control for the tensor Eval operation. */
function scalarIso(surface, fixedAxis, parameter) {
    const variableCount = fixedAxis === 0 ? surface.controlPoints[0].length : surface.controlPoints.length
    const poles = []
    const weights = surface.weights ? [] : null
    for (let index = 0; index < variableCount; index += 1) {
        const curve = {
            type: 'bspline_curve',
            degree: fixedAxis === 0 ? surface.uDegree : surface.vDegree,
            controlPoints: fixedAxis === 0 ? surface.controlPoints.map((row) => row[index]) : surface.controlPoints[index],
            weights: weights ? (fixedAxis === 0 ? surface.weights.map((row) => row[index]) : surface.weights[index]) : null,
            knotVector: fixedAxis === 0 ? surface.uKnotVector : surface.vKnotVector,
            periodic: fixedAxis === 0 ? surface.uPeriodic : surface.vPeriodic,
            domain: fixedAxis === 0 ? surface.uDomain : surface.vDomain
        }
        const options = { clampParameter: false, locateParameter: true }
        if (weights) {
            // B-spline isocurve extraction evaluates [x*w, y*w, z*w, w]; each homogeneous component is a polynomial curve.
            const numerator = {
                ...curve,
                weights: null,
                controlPoints: curve.controlPoints.map((pole, i) => pole.map((value) => value * curve.weights[i]))
            }
            const denominator = { ...curve, weights: null, controlPoints: curve.weights.map((weight) => [weight, 0, 0]) }
            const [weight] = BsplineCurve.evaluateParametricPosition(denominator, parameter, options)
            weights.push(weight)
            poles.push(BsplineCurve.evaluateParametricPosition(numerator, parameter, options).map((component) => component / weight))
        } else {
            poles.push(BsplineCurve.evaluateParametricPosition(curve, parameter, options))
        }
    }
    return { poles, weights }
}

test('tensor iso Eval retains scalar bits across degrees, rationality, unequal knots and periodic extrapolation', () => {
    for (const [uDegree, vDegree] of [
        [1, 1],
        [2, 3],
        [3, 2],
        [5, 3]
    ]) {
        for (const rational of [false, true]) {
            for (const periodic of [false, true]) {
                const surface = surfaceFor(uDegree, vDegree, rational, periodic)
                for (const fixedAxis of [0, 1]) {
                    for (const parameter of [-4.1, -0.71, -0.7, -0.13, -0, 0, 0.17, 0.42, 1.3, 4, 4.1, 8.1]) {
                        const expected = scalarIso(surface, fixedAxis, parameter)
                        const actual = evaluateBsplineIsoLattice(surface, fixedAxis, parameter)
                        assert.deepEqual(
                            actual.poles,
                            expected.poles,
                            JSON.stringify({ uDegree, vDegree, rational, periodic, fixedAxis, parameter })
                        )
                        assert.deepEqual(actual.weights, expected.weights)
                        actual.poles[0].fill(999)
                        assert.deepEqual(evaluateBsplineIsoLattice(surface, fixedAxis, parameter).poles, expected.poles)
                    }
                }
            }
        }
    }
})

test('iso root tracing reports the extracted curve and its fixed surface parameter', async (context) => {
    const { BsplineIsoProjection } = await import('../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs')
    const surface = surfaceFor(2, 3, false, false)
    const fixedValue = 0.23
    const expected = evaluateBsplineIsoLattice(surface, 0, fixedValue)
    const records = []
    const previous = process.env.DEBUG_ISO_CURVE_ROOT
    context.mock.method(console, 'log', (label, text) => {
        if (label === 'ISO_CURVE_DATA') {
            records.push(JSON.parse(text))
        }
    })
    try {
        process.env.DEBUG_ISO_CURVE_ROOT = '1'
        BsplineIsoProjection.projectPointToIsoLine(surface, [2.3, 1.9, 0.41], 0, fixedValue)
    } finally {
        if (previous === undefined) {
            delete process.env.DEBUG_ISO_CURVE_ROOT
        } else {
            process.env.DEBUG_ISO_CURVE_ROOT = previous
        }
    }
    assert.deepStrictEqual(records, [{
        fixedAxis: 0,
        fixedValue,
        degree: expected.degree,
        knotVector: expected.knotVector,
        poles: expected.poles,
        weights: expected.weights
    }])
})
