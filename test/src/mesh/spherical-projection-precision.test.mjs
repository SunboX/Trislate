import { SphericalCircleProjection } from '../../../src/mesh/sampler/sphere/patches/boundaries/projected-circle-pcurves.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('spherical pcurve singularity checks use face healing precision in working units', () => {
    for (const radius of [1, 2.4]) {
        for (const scale of [1, 0.0254]) {
            const diagonal = Math.SQRT1_2
            const surface = {
                type: 'sphere',
                origin: [0, 0, 0],
                xAxis: [1, 0, 0],
                yAxis: [0, 1, 0],
                zAxis: [0, 0, 1],
                radius
            }
            const circle = {
                type: 'circle',
                origin: [0, 0, 0],
                xAxis: [diagonal, 0, diagonal],
                yAxis: [0, 1, 0],
                zAxis: [-diagonal, 0, diagonal],
                radius
            }
            const settings = { lengthUnitScale: scale, repairPrecision: radius * 0.01 }
            const reference = SphericalCircleProjection.buildProjectedCircleUvEvaluator(circle, surface, 0, 1.2, {
                ...settings,
                modelPrecision: settings.repairPrecision
            })
            const actual = SphericalCircleProjection.buildProjectedCircleUvEvaluator(circle, surface, 0, 1.2, {
                ...settings,
                modelPrecision: radius * 0.8
            })
            assert.ok(reference)
            assert.ok(actual)
            assert.deepEqual(actual.surfacePcurve, reference.surfacePcurve)
        }
    }
})
