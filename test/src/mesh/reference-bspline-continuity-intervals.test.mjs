import { RailCurveDerivatives } from '../../../src/mesh/sampler/bspline/rails/curve-derivative-state.mjs'
import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const [degree, multiplicity] of [[4, 1], [5, 1], [5, 2], [11, 1]]) {
    test(`reference continuity enumeration and tangential walk for degree ${degree}, multiplicity ${multiplicity}`, async () => {
        const reference = await referencePromise
        for (const scale of [1, 1 / 25.4]) {
            const knots = [0, 0.7, 1.9, 3.4]
            const multiplicities = [degree + 1, multiplicity, multiplicity, degree + 1]
            const poleCount = multiplicities.reduce((sum, value) => sum + value, 0) - degree - 1
            const curve = {
                type: 'bspline_curve', degree, weights: null,
                controlPoints: Array.from({ length: poleCount }, (unused, index) => [
                    scale * (17 + index * 0.9), scale * (-5 + Math.sin(index * 0.6)), scale * (29 + Math.cos(index * 0.7))
                ]),
                knotVector: knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot)),
                domain: [0, 3.4]
            }
            for (const domain of [[0, 3.4], [0.31, 3.17]]) {
                const linearDeflection = 0.11 * scale
                const minimumLength = 0.011 * scale
                const angularDeflection = 0.4
                const expected = reference.TraceBSplineCurveProjection({
                    curve: { ...curve, domain, knots, multiplicities },
                    point: curve.controlPoints[0],
                    tessellation: { linearDeflection, angularDeflection, minimumLength }
                })
                assert.equal(expected.success, true)
                assert.deepEqual(RailCurveDerivatives.resolveBsplineContinuityIntervals(curve, ...domain), expected.continuityIntervals)
                const actual = TangentialDeflection.resolveBsplineParameters(curve, ...domain, {
                    linearDeflection, angularDeflection, minimumCurveLength: minimumLength
                })
                assert.equal(actual.length, expected.tessellatedParameters.length)
                actual.forEach((parameter, index) => assert.ok(Math.abs(parameter - expected.tessellatedParameters[index]) < 1e-9))
            }
        }
    })
}
