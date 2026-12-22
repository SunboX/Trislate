import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const degree of [2, 3, 5]) {
    test(`trimmed degree-${degree} curves preserve endpoint positions during 3D refinement`, async () => {
        const reference = await referencePromise
        const controlPoints = Array.from({ length: degree + 1 }, (unused, index) => [
            13.7 + index * 1.3,
            -2.3 + Math.sin(index * 0.73),
            7.1 + Math.cos(index * 0.91)
        ])
        for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
            for (const domain of [
                [0.13, 0.86],
                [0.031, 0.913]
            ]) {
                const curve = {
                    type: 'bspline_curve',
                    degree,
                    controlPoints,
                    knotVector: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)],
                    domain: [0, 1]
                }
                const settings = { linearDeflection: 0.013, angularDeflection: 0.43, minimumCurveLength: 0.0013, lengthUnitScale: scale }
                const expected = reference.TraceBSplineCurveProjection({
                    curve: {
                        degree,
                        controlPoints: controlPoints.map((point) => point.map((value) => value * scale)),
                        knots: [0, 1],
                        multiplicities: [degree + 1, degree + 1],
                        domain
                    },
                    point: controlPoints[0].map((value) => value * scale),
                    tessellation: {
                        linearDeflection: settings.linearDeflection * scale,
                        angularDeflection: settings.angularDeflection,
                        minimumLength: settings.minimumCurveLength * scale
                    }
                })
                assert.equal(expected.success, true)
                assert.deepEqual(TangentialDeflection.resolveBsplineParameters(curve, ...domain, settings), expected.tessellatedParameters)
            }
        }
    })
}

for (const degree of [1, 2, 3, 5]) {
    test(`degree-${degree} second derivatives include the interior point without another polynomial reduction`, async () => {
        const reference = await referencePromise
        const knots = [0, 0.17, 0.63, 1]
        const multiplicities = [degree + 1, 1, 1, degree + 1]
        const parameters = [0.13, 0.17, 0.37, 0.63, 0.89]
        for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
            const controlPoints = Array.from({ length: degree + 3 }, (_, index) =>
                [1.3 + index * 0.17, Math.sin(index * 0.37), Math.cos(index * 0.31)].map((value) => value * scale)
            )
            const curve = {
                type: 'bspline_curve',
                degree,
                controlPoints,
                domain: [0, 1],
                knotVector: knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
            }
            const expected = reference.TraceBSplineCurveProjection({
                curve: { degree, controlPoints, knots, multiplicities, domain: [0, 1] },
                point: controlPoints[0],
                parameters
            })
            assert.equal(expected.success, true)
            for (const sample of expected.evaluations) {
                const actual = BsplineCurve.evaluateCachedInteriorDerivatives(curve, sample.parameter)
                assert.deepEqual(actual[0], sample.adaptorD0Point)
                assert.deepEqual(actual[0], sample.adaptorPoint)
                assert.deepEqual(actual[1], sample.adaptorD1)
                assert.deepEqual(actual[2], sample.adaptorD2)
                actual.forEach((vector) => vector.fill(999))
                assert.deepEqual(BsplineCurve.evaluateCachedInteriorDerivatives(curve, sample.parameter)[0], sample.adaptorD0Point)
            }
            for (const parameter of [-0.01, 0, 1, 1.01]) assert.equal(BsplineCurve.evaluateCachedInteriorDerivatives(curve, parameter), null)
            assert.equal(BsplineCurve.evaluateCachedInteriorDerivatives(curve, 0.13, { adaptorBounds: [0.13, 0.89] }), null)
            assert.equal(BsplineCurve.evaluateCachedInteriorDerivatives({ ...curve, weights: controlPoints.map(() => 1) }, 0.37), null)
        }
    })
}
