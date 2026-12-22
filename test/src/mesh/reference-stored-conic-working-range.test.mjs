import { StoredPcurveParameters } from '../../../src/mesh/sampler/pcurves/stored/parameters.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})

for (const ellipse of [false, true]) {
    for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
        test(`stored ${ellipse ? 'ellipse' : 'circle'} endpoint range projects in working units at ${scale}`, async () => {
            const major = 1.2,
                minor = ellipse ? 0.7 : major
            const origin = [-0.23, 0.31, 0.47]
            const curve = {
                type: ellipse ? 'ellipse' : 'circle',
                origin,
                xAxis: [1, 0, 0],
                yAxis: [0, 1, 0],
                zAxis: [0, 0, 1],
                domain: [0, 2 * Math.PI],
                ...(ellipse ? { majorRadius: major, minorRadius: minor } : { radius: major })
            }
            const surface = {
                type: 'bspline_surface',
                uDegree: 1,
                vDegree: 1,
                uDomain: [-3, 3],
                vDomain: [-3, 3],
                uKnotVector: [-3, -3, 3, 3],
                vKnotVector: [-3, -3, 3, 3],
                controlPoints: [
                    [
                        [-3, -3, origin[2]],
                        [-3, 3, origin[2]]
                    ],
                    [
                        [3, -3, origin[2]],
                        [3, 3, origin[2]]
                    ]
                ]
            }
            const domain = [2.3, 4.7]
            const pcurve = {
                type: 'bspline_curve',
                degree: 2,
                domain,
                controlPoints: [
                    [origin[0] + major, origin[1], 0],
                    [origin[0] + major, origin[1] + minor, 0],
                    [origin[0], origin[1] + minor, 0]
                ],
                weights: [1, Math.SQRT1_2, 1],
                knotVector: [2.3, 2.3, 2.3, 4.7, 4.7, 4.7]
            }
            const curveDomain = [0.2, 1.1]
            const reference = await referencePromise
            const expected = curveDomain.map((parameter) => {
                const target = CurveGeometry.evaluatePoint(
                    {
                        ...curve,
                        origin: origin.map((value) => value * scale),
                        ...(ellipse ? { majorRadius: major * scale, minorRadius: minor * scale } : { radius: major * scale })
                    },
                    parameter
                )
                // This bilinear B-spline is the XY plane. Scaling its pcurve poles
                // on the reference plane preserves the same physical lifted curve.
                const projection = reference.TracePlanarCurveProjection({
                    curve: {
                        ...pcurve,
                        controlPoints: pcurve.controlPoints.map(([u, v]) => [u * scale, v * scale]),
                        knots: domain,
                        multiplicities: [3, 3]
                    },
                    support: { type: 'plane', origin: [0, 0, origin[2] * scale], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
                    point: target,
                    lower: domain[0],
                    upper: domain[1],
                    precision: 1e-7
                })
                assert.equal(projection.success, true)
                return projection.parameter
            })
            const actual = StoredPcurveParameters.resolveMatchingDomainPcurveDomain({}, surface, pcurve, curve, domain, curveDomain, { lengthUnitScale: scale })
            actual.forEach((parameter, index) =>
                assert.ok(Math.abs(parameter - expected[index]) < 1e-9, JSON.stringify({ actual, expected }))
            )
        })
    }
}
