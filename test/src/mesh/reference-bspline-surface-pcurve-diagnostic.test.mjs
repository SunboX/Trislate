import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('reference surface projection diagnostic exposes arbitrary spline pcurves and interpolation samples', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const scale of [1, 0.03, 0.001]) {
        const surface = {
            type: 'bspline_surface',
            uDegree: 1,
            vDegree: 1,
            uKnots: [0, 1],
            vKnots: [0, 1],
            uMultiplicities: [2, 2],
            vMultiplicities: [2, 2],
            uKnotVector: [0, 0, 1, 1],
            vKnotVector: [0, 0, 1, 1],
            uDomain: [0, 1],
            vDomain: [0, 1],
            controlPoints: [
                [
                    [0, 0, 0],
                    [0, 1, 0]
                ],
                [
                    [1, 0, 0],
                    [1, 1, 0.2]
                ]
            ].map((row) => row.map((point) => point.map((value) => value * scale)))
        }
        // The cubic follows S(t, t²) on the bilinear support.
        const curve = {
            type: 'bspline_curve',
            degree: 3,
            controlPoints: [
                [0, 0, 0],
                [1 / 3, 0, 0],
                [2 / 3, 1 / 3, 0],
                [1, 1, 0.2]
            ].map((point) => point.map((value) => value * scale)),
            domain: [0, 1],
            knots: [0, 1],
            multiplicities: [4, 4],
            knotVector: [0, 0, 0, 0, 1, 1, 1, 1]
        }
        const precision = 1e-8
        const parameters = [0, 0.27, 0.61, 1]
        const input = { surface, curve, point: [0, 0, 0], seedUv: [0, 0], precision, parameters }
        const expected = reference.TraceBSplineSurfaceNewton(input)
        assert.equal(expected.success, true)
        assert.equal(expected.type, 'bspline_curve')
        assert.equal(expected.trace.edges[0].interpolationSamples.length, 23)
        const actual = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, { modelPrecision: precision })
        assert.equal(actual.controlPoints.length, expected.poles.length)
        actual.controlPoints.forEach((point, index) => {
            assert.ok(Math.hypot(point[0] - expected.poles[index][0], point[1] - expected.poles[index][1]) < 1e-12)
        })
        parameters.forEach((parameter, index) => {
            const uv = ProjectedPcurveEvaluation.evaluateUv(actual, parameter)
            assert.ok(Math.hypot(uv[0] - expected.uvs[index][0], uv[1] - expected.uvs[index][1]) < 1e-12)
        })
        assert.equal(reference.TraceBSplineSurfaceNewton({ ...input, curve: { ...curve, controlPoints: [] } }).success, false)
    }
})

test('corner projection excludes an endpoint exactly one linear tolerance from the pole', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    // Rotating the plane places both UV coordinates inside the domain. The local
    // corner refinement and independent global search round the first pole differently.
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [2, 2],
        vMultiplicities: [2, 2],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [4, 3, 0]
            ],
            [
                [3, -4, 0],
                [7, -1, 0]
            ]
        ]
    }
    const precision = 1e-7
    for (const factor of [1 - Number.EPSILON, 1, 1 + Number.EPSILON]) {
        const curve = {
            type: 'bspline_curve',
            degree: 3,
            controlPoints: [
                [precision * factor, 0, 0],
                [7 / 3, -1 / 3, 0],
                [14 / 3, -2 / 3, 0],
                [7, -1, 0]
            ],
            domain: [0, 1],
            knots: [0, 1],
            multiplicities: [4, 4],
            knotVector: [0, 0, 0, 0, 1, 1, 1, 1]
        }
        const expected = reference.TraceBSplineSurfaceNewton({ surface, curve, point: curve.controlPoints[0], seedUv: [0, 0], precision })
        assert.equal(expected.success, true)
        const actual = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, { modelPrecision: precision })
        assert.equal(actual.type, expected.type)
        assert.deepEqual(actual.controlPoints.map((pole) => pole.slice(0, 2)), expected.poles)
    }
})
