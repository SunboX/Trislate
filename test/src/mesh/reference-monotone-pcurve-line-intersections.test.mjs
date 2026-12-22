import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { intersectMonotonePcurveWithVerticalLine } from '../../../src/brep/pcurves/monotone-pcurve-line-intersections.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print: () => {}, printErr: () => {} })

for (const degree of [1, 2, 3, 5]) {
    test(`implicit vertical-line roots retain reference degree-${degree} brackets and sampled zeros`, async () => {
        const reference = await referencePromise
        for (const interior of [[], [0.27, 0.74]]) {
            for (const exponent of [1, 1.7]) {
                for (const direction of [1, -1]) {
                    for (const scale of [1, 1 / 25.4, 7]) {
                        for (const offset of [0, 0.23, 2 * Math.PI]) {
                            const knots = [0, ...interior, 1].map((value) => 2.1 + value * 3.7)
                            const multiplicities = [degree + 1, ...interior.map(() => 1), degree + 1]
                            const count = multiplicities.reduce((sum, value) => sum + value, 0) - degree - 1
                            const controlPoints = Array.from({ length: count }, (_, index) => [
                                offset + direction * scale * (0.2 + (index / (count - 1)) ** exponent * 2.3),
                                scale * Math.sin(index * 0.7)
                            ])
                            const domain = [knots[0], knots.at(-1)]
                            const curve = { degree, controlPoints, knots, multiplicities, domain }
                            const pcurve = {
                                ...curve,
                                type: 'bspline_curve',
                                controlPoints: controlPoints.map((point) => [...point, 0]),
                                knotVector: knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
                            }
                            for (const fraction of [0.13, 0.5, 0.89]) {
                                const coordinate = controlPoints[0][0] + fraction * (controlPoints.at(-1)[0] - controlPoints[0][0])
                                const expected = reference.TracePlanarCurveProjection({
                                    curve, point: [0, 0], lower: domain[0], upper: domain[1], intersectU: coordinate
                                })
                                assert.equal(expected.success, true)
                                assert.deepEqual(
                                    intersectMonotonePcurveWithVerticalLine(pcurve, domain, coordinate),
                                    expected.intersections.map((point) => point.parameter),
                                    JSON.stringify({ degree, interior, exponent, direction, scale, offset, fraction })
                                )
                            }
                        }
                    }
                }
            }
        }
    })
}

test('implicit monotone branch delegates rational, nonmonotone and sampled-null curves', () => {
    const curve = {
        type: 'bspline_curve', degree: 2, domain: [0, 1], knotVector: [0, 0, 0, 1, 1, 1],
        controlPoints: [[0, 0, 0], [0.5, 1, 0], [1, 0, 0]]
    }
    assert.equal(intersectMonotonePcurveWithVerticalLine({ ...curve, weights: [1, 0.7, 1] }, curve.domain, 0.5), null)
    assert.equal(intersectMonotonePcurveWithVerticalLine({
        ...curve, controlPoints: [[0, 0, 0], [1, 1, 0], [0, 0, 0]]
    }, curve.domain, 0.5), null)
    assert.equal(intersectMonotonePcurveWithVerticalLine({
        ...curve, controlPoints: curve.controlPoints.map(([u, v, z]) => [u * 1e-12, v, z])
    }, curve.domain, 0), null)
})
