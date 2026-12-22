import { LiftedRuledPcurve } from '../../../src/brep/pcurves/lifted-ruled-pcurve-projection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print: () => {}, printErr: () => {} })

for (const variant of [
    { radius: 2.7, height: 1.9, origin: [0, 0, 0], parameter: 0.017453292519943295 },
    { radius: 4.7, height: 3.1, origin: [17.3, -4.1, 8.7], parameter: 0.017453292519943295 },
    { radius: 1.9, height: -2.3, origin: [-1.7, 11.3, -6.1], parameter: 0.043, rotated: true }
]) {
    test(`lifted cylinder extrema preserve finite support resolution ${JSON.stringify(variant)}`, async () => {
        const poles = [0, 6, 18, 36, 54, 72, 90, 108, 126, 144, 162, 174, 180].map((u) => [u, variant.height, 0])
        const knots = Array.from({ length: 11 }, (unused, index) => index / 10)
        const multiplicities = knots.map((unused, index) => (index === 0 || index === 10 ? 4 : 1))
        const curve = {
            type: 'bspline_curve',
            degree: 3,
            controlPoints: poles,
            weights: null,
            domain: [0, 1],
            knotVector: knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
        }
        const surface = {
            type: 'cylinder',
            radius: variant.radius,
            origin: variant.origin,
            xAxis: variant.rotated ? [0, 1, 0] : [1, 0, 0],
            yAxis: variant.rotated ? [0, 0, 1] : [0, 1, 0],
            zAxis: variant.rotated ? [1, 0, 0] : [0, 0, 1]
        }
        const target = LiftedRuledPcurve.evaluateSurfaceCurve(curve, surface, variant.parameter).point
        const expected = (await referencePromise).TracePlanarCurveProjection({
            curve: { ...curve, controlPoints: poles.map((point) => point.slice(0, 2)), knots, multiplicities },
            support: surface,
            point: target,
            lower: 0,
            upper: 1,
            precision: 1e-3
        })
        assert.equal(expected.success, true)
        const actual = LiftedRuledPcurve.projectEndpoints(curve, surface, [target], 1e-7)[0]
        assert.ok(actual)
        assert.equal(actual.parameter, expected.parameter)
        assert.deepEqual(actual.point, expected.projectedPoint)
    })
}
