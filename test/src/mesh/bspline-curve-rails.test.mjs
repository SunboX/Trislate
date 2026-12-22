import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

test('reference minimum-point replay completes the current insertion sweep after reaching its floor', () => {
    const parameters = [0, 1]

    TangentialDeflection.insertMinimumPointParameters(parameters, 4)

    assert.deepEqual(parameters, [0, 0.25, 0.5, 0.75, 1])
})

test('reference tangential-deflection minimum survives the analytic-line fast path', () => {
    const parameters = TangentialDeflection.resolveBsplineParameters(
        {
            type: 'ellipse',
            degree: 2,
            domain: [0, 1]
        },
        0,
        1,
        {
            linearDeflection: 0.01,
            angularDeflection: 0.5,
            minimumCurveLength: 0.001,
            lengthUnitScale: 1
        },
        {
            minimumPointCount: 4,
            evaluation: {
                evaluatePoint: (parameter) => [parameter, 0, 0],
                evaluateDerivativeState: (parameter) => ({
                    point: [parameter, 0, 0],
                    tangent: [1, 0, 0],
                    secondDerivative: [0, 0, 0]
                }),
                resolveContinuityIntervals: () => [0, 1]
            }
        }
    )

    assert.deepEqual(parameters, [0, 0.25, 0.5, 1])
})
