import { CylinderSplineCuts } from '../../../src/mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
    test(`periodic cutting-line ordinates follow reference complete-adaptor values: ${scale}`, async () => {
        const reference = await referencePromise
        for (const degree of [2, 3, 5]) {
            for (const reversed of [false, true]) {
                const domain = [2.1, 5.8]
                const knots = [domain[0], 3.3, 4.4, domain[1]]
                const multiplicities = [degree + 1, 1, 1, degree + 1]
                const count = multiplicities.reduce((a, b) => a + b, 0) - degree - 1
                const controlPoints = Array.from({ length: count }, (_, i) => [
                    0.6 * Math.cos((i / (count - 1)) * Math.PI * 2),
                    scale * (0.8 + Math.sin(i * 0.7))
                ])
                if (reversed) controlPoints.reverse()
                const curve = { degree, knots, multiplicities, domain, controlPoints }
                const pcurve = {
                    ...curve,
                    type: 'bspline_curve',
                    controlPoints: controlPoints.map((p) => [...p, 0]),
                    knotVector: knots.flatMap((knot, i) => Array(multiplicities[i]).fill(knot))
                }
                const intersections = CylinderSplineCuts.resolvePeriodicPcurveIntersections(pcurve, domain, 0)
                const expected = reference.TracePlanarCurveProjection({
                    curve,
                    point: [0, 0],
                    lower: domain[0],
                    upper: domain[1],
                    intersectU: 0
                })
                assert.equal(expected.success, true)
                assert.equal(intersections.length, expected.intersections.length)
                for (const intersection of intersections) {
                    assert.ok(expected.intersections.some((point) => Math.abs(point.parameter - intersection.parameter) < 1e-9))
                }
                // The implicit-line parameter comes from the point on the curve,
                // independently of the root solver’s temporary line coordinate.
                const evaluations = reference.TracePlanarCurveProjection({
                    curve,
                    point: [0, 0],
                    lower: domain[0],
                    upper: domain[1],
                    sampleParameters: intersections.map((p) => p.parameter)
                })
                assert.equal(evaluations.success, true)
                assert.deepEqual(
                    intersections.map((p) => p.lineParameter),
                    evaluations.evaluations.map((p) => p.d0Point[1])
                )
            }
        }
    })
}
