import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const rational of [false, true]) {
    for (const fixedAxis of [0, 1]) {
        test(`${rational ? 'rational' : 'polynomial'} boundary iso axis ${fixedAxis} retains reference forward and reversed parameters`, async () => {
            const reference = await referencePromise
            let interpolatedCases = 0
            for (const scale of [1, 1 / 25.4, 7]) {
                const surface = {
                    type: 'bspline_surface',
                    uDegree: 3,
                    vDegree: 2,
                    uKnots: [0, 1],
                    vKnots: [0, 1],
                    uMultiplicities: [4, 4],
                    vMultiplicities: [3, 3],
                    uKnotVector: [0, 0, 0, 0, 1, 1, 1, 1],
                    vKnotVector: [0, 0, 0, 1, 1, 1],
                    uDomain: [0, 1],
                    vDomain: [0, 1],
                    controlPoints: Array.from({ length: 4 }, (_, u) => Array.from({ length: 3 }, (_, v) =>
                        [0.2 + u * 0.7 + v * 0.11, -0.3 + v * 0.8 + u * 0.09, u * u * 0.17 + v * v * 0.23 + u * v * 0.07]
                            .map((value) => value * scale)
                    )),
                    ...(rational ? { weights: Array.from({ length: 4 }, (_, u) => Array.from({ length: 3 }, (_, v) => 0.8 + u * 0.13 + v * 0.09)) } : {})
                }
                // A collapsed endpoint makes line fitting's corner choice observable. The solver
                // then reaches its boundary-iso parameter test instead of always
                // accepting the preceding straight-pcurve optimization.
                for (let u = 0; u < 4; u += 1) {
                    for (let v = 0; v < 3; v += 1) {
                        if ((fixedAxis === 0 && v === 2) || (fixedAxis === 1 && u === 3)) {
                            surface.controlPoints[u][v] = [3 * scale, 2 * scale, scale]
                        }
                    }
                }
                for (const boundary of [0, 1]) {
                    for (const reverse of [false, true]) {
                        const poleIndex = boundary * (fixedAxis === 0 ? 3 : 2)
                        const poles = fixedAxis === 0 ? surface.controlPoints[poleIndex] : surface.controlPoints.map((row) => row[poleIndex])
                        const weights = rational ? (fixedAxis === 0 ? surface.weights[poleIndex] : surface.weights.map((row) => row[poleIndex])) : null
                        const degree = fixedAxis === 0 ? surface.vDegree : surface.uDegree
                        const curve = {
                            type: 'bspline_curve',
                            degree,
                            controlPoints: reverse ? poles.slice().reverse() : poles,
                            ...(weights ? { weights: reverse ? weights.slice().reverse() : weights } : {}),
                            domain: [0, 1],
                            knots: [0, 1],
                            multiplicities: [degree + 1, degree + 1],
                            knotVector: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)]
                        }
                        const parameters = [0.17, 0.63]
                        const expected = reference.TraceBSplineSurfaceNewton({ surface, curve, point: [0, 0, 0], seedUv: [0, 0], precision: 1e-7, parameters })
                        assert.equal(expected.success, true)
                        const actual = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, { modelPrecision: 1e-7 })
                        assert.equal(actual.type, expected.type)
                        if (expected.type === 'bspline_curve') {
                            interpolatedCases += 1
                            assert.deepEqual(actual.controlPoints.map((point) => point.slice(0, 2)), expected.poles, JSON.stringify({ scale, boundary, reverse }))
                        }
                        parameters.forEach((parameter, index) => {
                            const uv = ProjectedPcurveEvaluation.evaluateUv(actual, parameter)
                            assert.ok(Math.hypot(uv[0] - expected.uvs[index][0], uv[1] - expected.uvs[index][1]) < 1e-12)
                        })
                    }
                }
            }
            assert.ok(interpolatedCases > 0)
        })
    }
}
