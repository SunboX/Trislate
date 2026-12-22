import { ProjectionCurveSamples } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-curve-samples.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** A curved trim of a translated bilinear support, with eight principal knot spans. */
function geometry(scale, rational, reverse) {
    const knots = Array.from({ length: 9 }, (_, index) => index / 8)
    const multiplicities = knots.map((_, index) => index === 0 || index === 8 ? 4 : 1)
    const transfer = ([x, y, z]) => [x * scale, y * scale, z * scale - 3]
    const points = Array.from({ length: 11 }, (_, index) => transfer([0.1 + index * 0.075, 0.1 + 0.8 * (index / 11) ** 2, 0]))
    return {
        surface: {
            type: 'bspline_surface',
            uDegree: 1, vDegree: 1,
            uKnots: [0, 1], vKnots: [0, 1],
            uMultiplicities: [2, 2], vMultiplicities: [2, 2],
            uKnotVector: [0, 0, 1, 1], vKnotVector: [0, 0, 1, 1],
            uDomain: [0, 1], vDomain: [0, 1],
            controlPoints: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]].map((row) => row.map(transfer))
        },
        curve: {
            type: 'bspline_curve',
            degree: 3,
            knots, multiplicities,
            knotVector: knots.flatMap((value, index) => Array(multiplicities[index]).fill(value)),
            controlPoints: reverse ? points.reverse() : points,
            ...(rational ? { weights: points.map((_, index) => 1 + (index % 3) * 0.125) } : {})
        }
    }
}

test('pcurve construction uses the exact principal knot intervals intersecting a trimmed B-spline', async () => {
    const referenceBuild = await reference
    for (const [scale, rational, reverse] of [[1, false, false], [1 / 32, true, false], [8, false, true], [1, true, true]]) {
        const { surface, curve } = geometry(scale, rational, reverse)
        for (const first of [0.125 - 2e-13, 0.125, 0.125 + 2e-13]) {
            curve.domain = [first, 0.75]
            const expected = referenceBuild.TraceBSplineSurfaceNewton({
                curve, surface, point: [0, 0, 0], seedUv: [0, 0], precision: 1e-7, parameters: [first, 0.25, 0.75]
            })
            assert.equal(expected.success, true)
            const referenceSamples = expected.trace.edges[0].interpolationSamples
            assert.equal(referenceSamples.length, first < 0.125 ? 45 : 23)
            assert.deepEqual(ProjectionCurveSamples.sampleBoundary(curve, ...curve.domain).map((sample) => sample.parameter), referenceSamples.map((sample) => sample.parameter))
            const actual = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface)
            assert.deepEqual(actual.controlPoints.map((pole) => pole.slice(0, 2)), expected.poles)
            const traced = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, { onNewtonTrace() {} })
            assert.deepEqual(traced.controlPoints, actual.controlPoints)
        }
    }
})
