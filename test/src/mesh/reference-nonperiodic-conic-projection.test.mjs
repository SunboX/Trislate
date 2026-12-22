import { PlanarAnalyticPcurve } from '../../../src/brep/planar/geometry/analytic-pcurve.mjs'
import { Hyperbola } from '../../../src/brep/surfaces/analytic/conics/hyperbola.mjs'
import { Parabola } from '../../../src/brep/surfaces/analytic/conics/parabola.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { projectNonperiodicConicParameter } from '../../../src/brep/surfaces/analytic/conics/nonperiodic-conic-projection.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const modulePath = REFERENCE_DIAGNOSTIC_MODULE
const referencePromise = createRequire(import.meta.url)(modulePath)({ print: () => {}, printErr: () => {} })

for (const type of ['hyperbola', 'parabola']) {
    test(`STEP ${type} endpoint projection follows reference extrema across frames and scales`, async () => {
        const referenceBuild = await referencePromise
        for (const scale of [0.031, 1, 37]) {
            for (const rotated of [false, true]) {
                const curve = {
                    type,
                    origin: [2.7, -4.1, 1.9].map((value) => value * scale),
                    xAxis: rotated ? [0.6, 0.8, 0] : [1, 0, 0],
                    yAxis: rotated ? [-0.8, 0.6, 0] : [0, 1, 0],
                    zAxis: [0, 0, 1],
                    majorRadius: 3.7 * scale,
                    minorRadius: 1.3 * scale,
                    focalLength: 2.3 * scale
                }
                const evaluate = type === 'hyperbola' ? Hyperbola.point : Parabola.point
                for (const parameter of [-2.31, -0.37, 0, 0.83, 2.19]) {
                    for (const noise of [0, 0.000001, 0.7]) {
                        const point = evaluate(curve, parameter).map((value, axis) => value + [0.37, -0.81, 0.29][axis] * noise * scale)
                        for (const precision of [1e-7, 0.1 * scale]) {
                            const reference = referenceBuild.TraceNonperiodicConicProjection({ curve, point, precision })
                            assert.equal(reference.success, true)
                            // Use the oracle's actual orthonormal frame so this test isolates projection arithmetic.
                            const retained = Object.fromEntries(['origin', 'xAxis', 'yAxis', 'zAxis'].map((key) => [key, reference[key]]))
                            const actual = projectNonperiodicConicParameter({ ...curve, ...retained }, point, precision)
                            assert.ok(
                                Math.abs(actual - reference.parameter) <= 1e-13 * Math.max(1, Math.abs(reference.parameter)),
                                JSON.stringify({ type, scale, rotated, parameter, noise, precision, actual, referenceBuild: reference.parameter })
                            )
                        }
                    }
                }
            }
        }
    })
}

for (const type of ['hyperbola', 'parabola']) {
    test(`planar ${type} pcurve retains reference projected axes and parameters`, async () => {
        const referenceBuild = await referencePromise
        for (const scale of [0.031, 1, 37]) {
            for (const tilted of [false, true]) {
                const curve = {
                    type,
                    origin: [2.7, -4.1, 1.9].map((value) => value * scale),
                    xAxis: [1, 0, 0],
                    yAxis: [0, 1, 0],
                    zAxis: [0, 0, 1],
                    majorRadius: 3.7 * scale,
                    minorRadius: 1.3 * scale,
                    focalLength: 2.3 * scale
                }
                const plane = {
                    type: 'plane',
                    origin: [-1.2, 0.9, 3.4].map((value) => value * scale),
                    xAxis: tilted ? [0.8, 0, -0.6] : [1, 0, 0],
                    yAxis: [0, 1, 0],
                    zAxis: tilted ? [0.6, 0, 0.8] : [0, 0, 1]
                }
                const parameters = [-1.3, 0.2, 2.1]
                const reference = referenceBuild.TraceNonperiodicConicProjection({ curve, plane, parameters, point: curve.origin })
                assert.equal(reference.success, true)
                const pcurve = PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(curve, plane)
                assert.ok(pcurve)
                for (const [index, parameter] of parameters.entries()) {
                    const actual = pcurve.evaluateUv(parameter)
                    for (let axis = 0; axis < 2; axis += 1) {
                        assert.ok(
                            Math.abs(actual[axis] - reference.planarUvs[index][axis]) < 1e-12 * Math.max(1, scale),
                            JSON.stringify({ type, scale, tilted, parameter, actual, referenceBuild: reference.planarUvs[index] })
                        )
                    }
                }
            }
        }
    })
}

for (const type of ['hyperbola', 'parabola']) {
    test(`conical ${type} pcurves reproduce reference line fitting and cubic interpolation`, async () => {
        const referenceBuild = await referencePromise
        const { AnalyticPcurveInterpolation } = await import(
            '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
        )
        const { ProjectedPcurveEvaluation } = await import(
            '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
        )
        for (const scale of [0.031, 1, 37]) {
            for (const domain of [[-1.7, -1.1], [0.07, 0.4], [1.7, 1.85]]) {
                const curve = {
                    type, origin: [1.1, 4.3, 0.2], xAxis: [0, 1, 0], yAxis: [0, 0, 1], zAxis: [1, 0, 0],
                    majorRadius: 3.7, minorRadius: 1.3, focalLength: 2.3, degree: 2, domain
                }
                const cone = {
                    type: 'cone', origin: [1.3, 0.5, -1.2], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1],
                    radius: 5.3, semiAngle: 0.37
                }
                const parameterScale = type === 'parabola' ? scale : 1
                const parameters = [domain[0], (domain[0] + domain[1]) / 2, domain[1]].map((value) => value * parameterScale)
                const reference = referenceBuild.TraceNonperiodicConicProjection({
                    curve: { ...curve, origin: curve.origin.map((value) => value * scale),
                        majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale, focalLength: curve.focalLength * scale },
                    cone: { ...cone, origin: cone.origin.map((value) => value * scale), radius: cone.radius * scale },
                    parameters, point: curve.origin, precision: 1e-7 * scale
                })
                assert.equal(reference.success, true)
                const pcurve = AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, cone, { lengthUnitScale: scale, modelPrecision: 1e-7 })
                assert.ok(pcurve)
                for (const [index, parameter] of parameters.entries()) {
                    const uv = ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
                    const actual = [uv[0], uv[1] * scale / Math.cos(cone.semiAngle)]
                    for (let axis = 0; axis < 2; axis += 1) {
                        assert.ok(Math.abs(actual[axis] - reference.projectedUvs[index][axis]) < 1e-11 * Math.max(1, scale),
                            JSON.stringify({ type, scale, domain, parameter, actual, referenceBuild: reference.projectedUvs[index] }))
                    }
                }
            }
        }
    })
}
