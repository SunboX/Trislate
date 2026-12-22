import { EllipseExtrema } from '../../../src/brep/surfaces/analytic/conics/ellipse-extrema.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


test('reference ellipse extrema does not depend on host trigonometric implementations', () => {
    const ellipse = {
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        majorRadius: 2,
        minorRadius: 1
    }
    const point = [Math.sqrt(2), Math.sqrt(0.5), 0]
    const originalSine = Math.sin
    const originalCosine = Math.cos
    const originalArctangent = Math.atan

    try {
        Math.sin = () => {
            throw new Error('host sine used')
        }
        Math.cos = () => {
            throw new Error('host cosine used')
        }
        Math.atan = () => {
            throw new Error('host arctangent used')
        }

        assert.ok(Number.isFinite(EllipseExtrema.resolveEllipseClosestParameter(ellipse, point)))
    } finally {
        Math.sin = originalSine
        Math.cos = originalCosine
        Math.atan = originalArctangent
    }
})
