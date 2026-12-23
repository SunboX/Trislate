import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { resolveTransferredLineDirection } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { resolveCylinderPcurveDomain } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})

for (const angle of [0.6, -0.8]) {
    test(`rejected cylinder chords interpolate a cubic at the ${angle > 0 ? 'lower' : 'upper'} seam boundary`, async () => {
        const reference = await referencePromise
        const radius = 4
        const surface = { type: 'cylinder', origin: [-1, 2, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius }
        // This offset stays within the seam tolerance at all scales, but a radial projection would give nonzero U.
        const seam = [3, 2 + 1e-9, 1]
        const other = [-1 + radius * Math.cos(angle), 2 + radius * Math.sin(angle), 3]
        const [start, end] = angle > 0 ? [seam, other] : [other, seam]
        const curve = { type: 'line', origin: start, direction: end.map((value, axis) => value - start[axis]) }
        for (const lengthUnitScale of [1, 0.001, 25.4]) {
            const settings = { lengthUnitScale, modelPrecision: 1e-6 }
            const { domain, workingCurveDomain } = resolveCylinderPcurveDomain({ start, end }, curve, settings)
            const actual = AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve({ ...curve, domain }, surface, {
                ...settings,
                workingCurveDomain
            })
            const [first, last] = workingCurveDomain
            const parameters = Array.from({ length: 17 }, (_, i) => (i === 16 ? last : first + ((last - first) * i) / 16))
            const origin = curve.origin.map((value) => value * lengthUnitScale)
            const expected = reference.TraceAnalyticSurfaceParameters({
                surface: {
                    ...surface,
                    origin: surface.origin.map((value) => value * lengthUnitScale),
                    radius: radius * lengthUnitScale
                },
                points: [origin],
                lineCurve: { origin, direction: resolveTransferredLineDirection(curve, lengthUnitScale), domain: workingCurveDomain },
                parameters,
                precision: settings.modelPrecision * lengthUnitScale
            })
            assert.equal(expected.success, true)
            assert.equal(expected.type, 'bspline_curve')
            assert.equal(expected.degree, 3)
            assert.equal(actual.type, expected.type)
            assert.equal(actual.degree, expected.degree)
            const working = actual.workingUnitPcurve
            assert.deepStrictEqual(working.controlPoints.map((pole) => pole.slice(0, 2)), expected.poles)
            assert.deepStrictEqual(working.knotVector, expected.knots.flatMap((knot, i) => Array(expected.multiplicities[i]).fill(knot)))
            const seamUv = ProjectedPcurveEvaluation.evaluateUv(actual, angle > 0 ? first : last)
            assert.ok(Math.abs(seamUv[0] - (angle > 0 ? 0 : 2 * Math.PI)) < 1e-13)
            for (const [index, parameter] of parameters.entries()) {
                const [u, v] = ProjectedPcurveEvaluation.evaluateUv(actual, parameter)
                const [expectedU, expectedV] = expected.uvs[index]
                assert.ok(Math.hypot(u - expectedU, v * lengthUnitScale - expectedV) < 1e-10 * Math.max(1, lengthUnitScale))
            }
        }
    })
}

test('cylinder owners preserve the reference pcurve after a turn near the endpoint changes its periodic branch', async () => {
    const reference = await referencePromise
    const parameters = [0, 0.125, 0.375, 0.5, 0.875, 1]
    for (const { angles, radius, scale, tolerance, reversed } of [
        { angles: [0.6, 0.66, 0.74, 0.71], radius: 2, scale: 1, tolerance: 0.06 },
        { angles: [1.2, 1.28, 1.37, 1.34], radius: 4, scale: 0.0254, tolerance: 0.08 },
        { angles: [-0.9, -0.98, -1.08, -1.05], radius: 1.3, scale: 25.4, tolerance: 0.08, reversed: true },
        { angles: [0.6, 0.64, 0.68, 0.72], radius: 2, scale: 1, tolerance: 0.06 }
    ]) {
        // The first three curves reverse angular direction just before their last point.
        // The fourth progresses monotonically and lets line fitting retain the endpoint chord.
        const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius }
        const controlPoints = angles.map((u, index) => [radius * Math.cos(u), radius * Math.sin(u), index * 0.1])
        const curve = { type: 'bspline_curve', degree: 3, controlPoints, knotVector: [0, 0, 0, 0, 1, 1, 1, 1], weights: null, domain: [0, 1] }
        const edge = {
            curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
            curveMatchesEdgeOrientation: !reversed,
            start: reversed ? controlPoints.at(-1) : controlPoints[0],
            end: reversed ? controlPoints[0] : controlPoints.at(-1),
            transferredParameterRange: curve.domain
        }
        const settings = { lengthUnitScale: scale, modelPrecision: tolerance * radius }
        const expected = reference.TraceAnalyticSurfaceParameters({
            surface: { ...surface, radius: radius * scale },
            curve: {
                degree: 3,
                controlPoints: controlPoints.map((point) => point.map((value) => value * scale)),
                knots: [0, 1],
                multiplicities: [4, 4],
                domain: curve.domain
            },
            precision: settings.modelPrecision * scale,
            points: [surface.origin],
            parameters
        })
        assert.equal(expected.success, true)
        const owner = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings)
        const pcurve = owner.pcurve.workingUnitPcurve
        assert.equal(pcurve.type, expected.type)
        assert.equal(pcurve.degree, expected.degree)
        assert.deepStrictEqual(pcurve.controlPoints.map((point) => point.slice(0, 2)), expected.poles)
        assert.deepStrictEqual(pcurve.knotVector, expected.knots.flatMap((value, index) => Array(expected.multiplicities[index]).fill(value)))
        assert.deepStrictEqual(
            parameters.map((value) => BsplineCurve.evaluateAdaptorPoint(pcurve, value, curve.domain).slice(0, 2)),
            expected.uvs
        )
        assert.equal(PcurveEvaluation.shouldUseEndpointLinePcurve(edge, curve, surface, settings), expected.degree === 1)
    }
})
