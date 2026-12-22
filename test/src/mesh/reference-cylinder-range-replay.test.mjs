import { SurfaceBandStitching } from '../../../src/mesh/sampler/bands/fallback-band-stitching.mjs'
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

test('reference cylinder V-range sampling applies the face location transform', () => {
    const surface = {
        type: 'cylinder',
        origin: [0.3, -1.2, 2.4],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius: 2.75
    }
    const angle = 0.73
    const cosine = Math.cos(angle)
    const sine = Math.sin(angle)
    const faceLocation = [
        [cosine, 0, sine, 13.2],
        [sine, 0, -cosine, -7.7],
        [0, 1, 0, 4.1],
        [0, 0, 0, 1]
    ]

    assert.equal(SurfaceBandStitching.computeCylinderRangeLengthV(surface, 0.2, 5.8, -1.3, 2.9, faceLocation), 4.199999999999999)
})
