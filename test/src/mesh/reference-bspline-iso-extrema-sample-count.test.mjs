import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds an open ruled support whose first U boundary is the supplied degree's polynomial or rational curve. */
function createBoundaryIso(degree, multipleSpans, rational) {
    const knots = multipleSpans ? [-0.125, 0.68, 1.2] : [-0.125, 1.2]
    const multiplicities = multipleSpans ? [degree + 1, degree - 1, degree + 1] : [degree + 1, degree + 1]
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const controlPoints = Array.from({ length: knotVector.length - degree - 1 }, (_, i) => [
        8.333 + i * 0.073 + 0.04 * Math.sin(i * 0.3),
        -3.8 + Math.cos(0.7 * i) * 0.09,
        1.25 + i * 0.013 + 0.03 * Math.sin(i)
    ])
    const weights = rational ? controlPoints.map((_, i) => 1 + i * 0.013) : undefined
    const domain = [knots[0], knots.at(-1)]
    const curve = { degree, knots, multiplicities, controlPoints, weights, domain }
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: degree,
        uDomain: [0, 1],
        vDomain: domain,
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: knotVector,
        controlPoints: [controlPoints, controlPoints.map(([x, y, z]) => [x, y + 0.37, z - 0.04])],
        weights: rational ? [weights, weights] : undefined
    }
    return { curve, surface }
}

test('B-spline boundary projections retain the reference degree-dependent root brackets', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    const precision = 1e-7
    for (const degree of [3, 9, 10, 11, 17, 25]) {
        for (const multipleSpans of [false, true]) {
            for (const rational of [false, true]) {
                const { curve, surface } = createBoundaryIso(degree, multipleSpans, rational)
                const parameters = multipleSpans ? [0.6799985, 0.680002, 0.836354] : [0.42, 0.84371]
                const samples = reference.TraceBSplineCurveProjection({ curve, point: curve.controlPoints[0], precision, parameters })
                assert.equal(samples.success, true)
                for (const { parameter, d0Point } of samples.evaluations) {
                    const point = [d0Point[0], d0Point[1] + 7e-9, d0Point[2] - 3e-9]
                    const expected = reference.TraceBSplineCurveProjection({ curve, point, precision })
                    assert.equal(expected.success, true)
                    const actual = BsplineIsoProjection.projectPointToIsoLine(surface, point, 0, 0, { precision })
                    const label = JSON.stringify({ degree, multipleSpans, rational, parameter })
                    assert.deepEqual(actual.uv, [0, expected.parameter], label)
                    assert.equal(Math.sqrt(actual.distance), expected.distance, label)
                }
            }
        }
    }
})
