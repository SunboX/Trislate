import { StepEdgeParameters } from '../../../src/brep/transfer/edge-parameter.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {},
    printErr: () => {}
})

const variants = [
    { controlPoints: [[-2.75, 1.2, 0.3], [-2.25, 1.2, 0.3]], knots: [0, 1], multiplicities: [2, 2] },
    { controlPoints: [[0.3, -2.7, 1.4], [1.1, -2.3, 1.8]], knots: [0, 1], multiplicities: [2, 2] },
    { controlPoints: [[1.3, -0.4, 2.1], [2.2, 0.2, 2.1], [2.2, 1.1, 2.9]], knots: [0, 0.4, 1], multiplicities: [2, 1, 2] },
    { controlPoints: [[-2.75, 1.2, 0.3], [-2.25, 1.2, 0.3]], knots: [0, 1], multiplicities: [2, 2], weights: [1, 0.7] }
]

for (const [index, descriptor] of variants.entries()) {
    test(`degree-one STEP curve transfer retains exact reference knot-span projections for variant ${index}`, async () => {
        const reference = await referencePromise
        const curve = {
            type: 'bspline_curve',
            degree: 1,
            ...descriptor,
            knotVector: descriptor.knots.flatMap((knot, index) => Array(descriptor.multiplicities[index]).fill(knot)),
            domain: [0, 1]
        }
        for (const parameter of [0.001, 0.23, 0.61, 0.999]) {
            const point = BsplineCurve.evaluateParametricPosition(curve, parameter).map((value, axis) => value + (axis === 2 ? 0.0003 : 0))
            const expected = reference.TraceBSplineCurveProjection({ curve, point, precision: 0.001 })
            assert.equal(expected.success, true)
            const actual = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, { modelPrecision: 0.001 })
            assert.equal(actual, expected.parameter, `Retained STEP parameter near ${parameter}`)
        }
    })
}

test('STEP transfer uses reference sampled projection when a bounded linear curve has no global extremum', async () => {
    const reference = await referencePromise
    for (const descriptor of variants.slice(0, 2)) {
        const curve = {
            type: 'bspline_curve',
            degree: 1,
            ...descriptor,
            knotVector: [0, 0, 1, 1],
            domain: [0, 1]
        }
        for (const scale of [1, 25.400000000000002, 1 / 25.4]) {
            const workingCurve = { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
            for (const parameter of [-2e-7, 1 + 2e-7]) {
                const point = BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false })
                const expected = reference.TraceBSplineCurveProjection({
                    curve: workingCurve,
                    point: point.map((value) => value * scale),
                    precision: 0.0001 * scale
                })
                assert.equal(expected.success, true)
                const retained = Math.max(curve.domain[0], Math.min(curve.domain[1], expected.parameter))
                const actual = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, { modelPrecision: 0.0001, lengthUnitScale: scale })
                assert.equal(actual, retained, JSON.stringify({ scale, parameter, expected }))
            }
        }
    }
})
