import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Supplies a straight generator or a curved cubic projected onto an ordinary cone. */
function geometry(kind) {
    return {
        cone: { type: 'cone', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 3.7, semiAngle: 0.37 },
        curve: {
            type: 'bspline_curve', degree: 3, domain: [0, 1], knots: [0, 1], multiplicities: [4, 4],
            knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
            controlPoints: kind === 'straight'
                ? [[3.7, 0, 0], [3.9, 0, 0.2 / Math.tan(0.37)], [4.1, 0, 0.4 / Math.tan(0.37)], [4.3, 0, 0.6 / Math.tan(0.37)]]
                : [[3.7, 0, 0], [3.3, 2.1, 0.7], [2.4, 3.8, 1.4], [0.5, 4.2, 2.1]]
        }
    }
}

for (const kind of ['straight', 'curved']) {
    for (const scale of [1, 0.001, 25.4]) {
        test(`retained ${kind} conical pcurves preserve reference coefficients at scale ${scale}`, async () => {
            const { curve, cone } = geometry(kind)
            const parameters = [0, 0.17, 0.61, 1]
            const reference = (await referencePromise).TraceAnalyticSurfaceParameters({
                surface: { ...cone, radius: cone.radius * scale },
                curve: { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) },
                points: [[0, 0, 0]], parameters, precision: 1e-7 * scale
            })
            assert.equal(reference.success, true)
            PcurveCache.withScope(() => {
                for (let repeat = 0; repeat < 3; repeat += 1) {
                    const actual = AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(structuredClone(curve), structuredClone(cone), { lengthUnitScale: scale, modelPrecision: 1e-7 })
                    const working = actual.workingUnitPcurve ?? actual
                    assert.equal(working.type, reference.type)
                    assert.equal(working.degree, reference.degree)
                    assert.deepEqual(working.controlPoints.map((point) => point.slice(0, 2)), reference.poles)
                    assert.deepEqual([...new Set(working.knotVector)], reference.knots)
                    assert.deepEqual(parameters.map((parameter) => ProjectedPcurveEvaluation.evaluateUv(working, parameter)), reference.uvs)
                    working.controlPoints[0].fill(123)
                    actual.controlPoints[0].fill(456)
                }
            })
        })
    }
}

test('conical retention separates working domains, precision, units and endpoint branches', () => {
    const { curve, cone } = geometry('curved')
    const variants = [
        {},
        { workingCurveDomain: [0.13, 0.83] },
        { repairPrecision: 1e-5 },
        { modelPrecision: 0.2, repairPrecision: 1e-7, endpointProjectionCache: [{ point: [1, 2, 3], uv: [4, 5] }] },
        { lengthUnitScale: 0.031 },
        { endpointProjectionSeeds: [[2 * Math.PI, 0], null] },
        { endpointProjectionSeeds: [null, [2 * Math.PI, 1]] }
    ]
    const options = variants.map((variant) => ({ modelPrecision: 1e-7, ...variant }))
    const expected = options.map((settings) => AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, cone, settings))
    PcurveCache.withScope(() => {
        for (let repeat = 0; repeat < 3; repeat += 1) {
            for (const [index, settings] of options.entries()) {
                const actual = AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, cone, settings)
                assert.deepEqual(actual, expected[index])
                actual.controlPoints[0].fill(999)
                actual.workingUnitPcurve.controlPoints[0].fill(999)
            }
        }
    })
})
