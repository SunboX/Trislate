import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { buildPlanarBsplinePcurve } from '../../../src/mesh/sampler/planar/curve-pcurve.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {},
    printErr: () => {}
})
const surface = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
const variants = [
    { degree: 1, controlPoints: [[-0.7, -2, 0], [-0.7, -1.5, 0]], knots: [0, 1], multiplicities: [2, 2] },
    { degree: 1, controlPoints: [[1.2, -2, 0], [0.4, -1.1, 0], [-0.7, 0.3, 0]], knots: [0, 0.4, 1], multiplicities: [2, 1, 2] },
    { degree: 3, controlPoints: [[0.1, -2, 0], [0.8, -1.5, 0], [-0.4, 0.2, 0], [1.1, 0.6, 0]], knots: [0, 1], multiplicities: [4, 4] }
]

for (const [index, descriptor] of variants.entries()) {
    test(`planar B-spline adaptor ${index} matches the expected positions at trimmed endpoints and interior samples`, async () => {
        const reference = await referencePromise
        const curve = {
            type: 'bspline_curve',
            ...descriptor,
            knotVector: descriptor.knots.flatMap((knot, index) => Array(descriptor.multiplicities[index]).fill(knot)),
            domain: [0, 1]
        }
        const bounds = [0.0010000000000000846, 0.9990000000000006]
        const parameters = [bounds[0], 0.19, 0.61, bounds[1]]
        const expected = reference.TracePlanarCurveProjection({
            curve: { ...curve, controlPoints: curve.controlPoints.map((point) => point.slice(0, 2)) },
            point: [0, 0, 0],
            lower: bounds[0],
            upper: bounds[1],
            support: surface,
            parameters
        })
        assert.equal(expected.success, true)
        const actual = buildPlanarBsplinePcurve(curve, surface, { adaptorBounds: bounds })
        for (const [sampleIndex, parameter] of parameters.entries()) {
            assert.deepEqual(actual.evaluateUv(parameter), expected.evaluations[sampleIndex].d0Point.slice(0, 2))
        }
    })
}
