import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { evaluateProjectionCurveEndpoints } from '../../../src/mesh/sampler/bspline/rails/projection-curve-endpoints.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const frame of [
    { xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] },
    { xAxis: [0, 1, 0], yAxis: [0, 0, 1], zAxis: [1, 0, 0] }
]) {
    test(`projection cache retains both conic endpoints: ${JSON.stringify(frame)}`, async () => {
        const reference = await referencePromise
        for (const radius of [0.55, 2.3]) {
            const curve = { type: 'circle', ...frame, origin: [1.37, -2.19, 0.71], radius }
            for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
                for (const domain of [
                    [0, 2 * Math.PI],
                    [0.23, 2.7],
                    [Math.PI, 3 * Math.PI]
                ]) {
                    const expected = reference.TraceCircularCurveTessellation({
                        frame: { ...frame, origin: curve.origin.map((value) => value * scale) },
                        radius: radius * scale,
                        first: domain[0],
                        last: domain[1],
                        linearDeflection: 0.003 * scale,
                        angularDeflection: 0.5,
                        minimumLength: 0.0003 * scale
                    })
                    assert.equal(expected.success, true)
                    const actual = evaluateProjectionCurveEndpoints(curve, domain, scale)
                    assert.deepEqual(actual.first, expected.points[0])
                    assert.deepEqual(actual.last, expected.points.at(-1))
                }
            }
        }
    })
}

for (const degree of [2, 3]) {
    test(`projection cache retains reference B-spline endpoint evaluation at degree ${degree}`, async () => {
        const reference = await referencePromise
        const curve = {
            type: 'bspline_curve',
            degree,
            controlPoints: Array.from({ length: degree + 1 }, (point, index) => [
                1.37 + index * 0.13,
                -2.19 + index * 0.27,
                0.71 - index * 0.07
            ]),
            knotVector: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)]
        }
        for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
            for (const domain of [
                [0, 1],
                [0.17, 0.83]
            ]) {
                const expected = reference.TraceBSplineCurveProjection({
                    curve: {
                        ...curve,
                        controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)),
                        knots: [0, 1],
                        multiplicities: [degree + 1, degree + 1],
                        domain
                    },
                    point: [0, 0, 0],
                    parameters: domain
                })
                assert.equal(expected.success, true)
                const actual = evaluateProjectionCurveEndpoints(curve, domain, scale)
                assert.deepEqual(actual.first, expected.evaluations[0].d0Point)
                assert.deepEqual(actual.last, expected.evaluations[1].d0Point)
            }
        }
    })
}
