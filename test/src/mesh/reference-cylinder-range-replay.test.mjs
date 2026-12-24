import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

test('reference arc steps use the direct deflection formula', () => {
    const radius = 2.75
    const settings = {
        linearDeflection: 0.015,
        angularDeflection: 0.5,
        minimumCurveLength: 0
    }

    assert.equal(CircularRailSampling.resolveArcAngularStep(radius, settings), 2 * Math.acos(Math.max(1 - settings.linearDeflection / radius, 0)))
})
