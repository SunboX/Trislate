import assert from 'node:assert/strict'
import test from 'node:test'

import {
    resolveSphericalMeridianParameters as resolveSingleCircleSphericalPoleSeamParameters
} from '../../../src/mesh/sampler/sphere/patches/boundaries/periodic-seams.mjs'

test('single-circle spherical caps tessellate synthetic pole seams like reference meridian curves', () => {
    const parameters = resolveSingleCircleSphericalPoleSeamParameters(
        { type: 'sphere', radius: 0.431727855621076 },
        1.1913482466568857,
        Math.PI / 2,
        {
            linearDeflection: 0.004950832296761918,
            angularDeflection: 0.5,
            minimumCurveLength: 0.0004950832296761918
        }
    )

    assert.deepEqual(parameters, [1.1913482466568857, 1.359991837829335, 1.4653940823121157, Math.PI / 2])
})

test('single-circle spherical caps walk long healed seams on the reference C1 curve approximation', () => {
    const parameters = resolveSingleCircleSphericalPoleSeamParameters(
        { type: 'sphere', radius: 0.354016841609283 },
        -1.1273417083086308,
        Math.PI / 2,
        {
            linearDeflection: 0.002978991669334848,
            angularDeflection: 0.5,
            minimumCurveLength: 0.0002978991669334848
        }
    )
    const curveParameterValues = [
        -1.1273417083086308,
        -0.943897928270017,
        -0.760454148231428,
        -0.57698025042692,
        -0.39351945072522976,
        -0.2100664278610107,
        -0.026609492761831666,
        0.1568580753873725,
        0.3403334366443369,
        0.5238073139499324,
        0.707271633051866,
        0.8907263444207238,
        1.074180464462632,
        1.2576451779687003,
        1.4142207523817985,
        Math.PI / 2
    ]

    assert.equal(parameters.length, curveParameterValues.length)
    for (let index = 0; index < curveParameterValues.length; index += 1) {
        assert.ok(Math.abs(parameters[index] - curveParameterValues[index]) <= 1e-12, `parameter ${index} drifted from the reference healed seam`)
    }
})
