import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { TorusEdgePolygons } from '../../../src/mesh/sampler/torus/trimmed-faces/edge-polygons.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


/**
 * Creates an analytic circular trim with an arbitrary placement and parameter interval.
 *
 * @param {number} radius Circle radius.
 * @param {number[]} origin Circle center.
 * @param {number} startParameter First circular parameter.
 * @param {number} endParameter Last circular parameter.
 * @returns {object} Topological edge descriptor.
 */
function createCircularTrim(radius, origin, startParameter, endParameter) {
    const curve = {
        name: 'CIRCLE',
        linkedArgs: [
            '',
            {
                name: 'AXIS2_PLACEMENT_3D',
                linkedArgs: [
                    '',
                    { name: 'CARTESIAN_POINT', linkedArgs: ['', origin] },
                    { name: 'DIRECTION', linkedArgs: ['', [0, 1, 0]] },
                    { name: 'DIRECTION', linkedArgs: ['', [0, 0, 1]] }
                ]
            },
            radius
        ]
    }
    const descriptor = AnalyticGeometry.describeCurve(curve)
    return {
        curve,
        curveType: 'CIRCLE',
        sameSense: true,
        start: AnalyticGeometry.evaluateCirclePoint(descriptor, startParameter),
        end: AnalyticGeometry.evaluateCirclePoint(descriptor, endParameter),
        trimmedSweep: endParameter - startParameter
    }
}

test('circular trim discretization follows its placement and the reference angular deflection', () => {
    const edge = createCircularTrim(0.05, [4, -3, 2], 0.3, 1.5)
    const settings = { linearDeflection: 0.01, angularDeflection: 0.4 }
    const points = TorusEdgePolygons.resolveCornerEdgePoints(edge, null, settings)
    const curve = AnalyticGeometry.describeCurve(edge.curve)

    // Curve tessellator halves the angle to 0.2; circular arc sampling then
    // divides this 1.2-radian interval into six equal parameter segments.
    assert.equal(points.length, 7)
    for (let index = 0; index < points.length; index += 1) {
        const expected = AnalyticGeometry.evaluateCirclePoint(curve, 0.3 + (1.2 * index) / 6)
        assert.ok(Math.hypot(...points[index].map((value, axis) => value - expected[axis])) < 1e-12)
    }
})

test('circular trim discretization scales with geometry and responds to tighter deflection', () => {
    const first = createCircularTrim(0.05, [0, 0, 0], 0, Math.PI / 2)
    const scaled = createCircularTrim(0.35, [0, 0, 0], 0, Math.PI / 2)
    const settings = { linearDeflection: 0.002, angularDeflection: 0.5 }
    const firstPoints = TorusEdgePolygons.resolveCornerEdgePoints(first, null, settings)
    const scaledPoints = TorusEdgePolygons.resolveCornerEdgePoints(scaled, null, { ...settings, linearDeflection: 0.014 })
    const refinedPoints = TorusEdgePolygons.resolveCornerEdgePoints(first, null, { ...settings, linearDeflection: 0.00001 })

    assert.ok(firstPoints.length > 2)
    assert.equal(scaledPoints.length, firstPoints.length)
    assert.ok(refinedPoints.length > firstPoints.length)
    for (let index = 0; index < firstPoints.length; index += 1) {
        assert.ok(Math.hypot(...firstPoints[index].map((value, axis) => value * 7 - scaledPoints[index][axis])) < 1e-12)
    }
})

test('a mixed B-spline boundary uses the reference circular parameter budget', () => {
    const edge = createCircularTrim(0.05, [4, -3, 2], 0.3, 1.5)
    const settings = { linearDeflection: 0.01, angularDeflection: 0.4 }
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uPeriodic: false,
        vPeriodic: false,
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: [
            [[3.9, -3, 1.9], [4.1, -3, 1.9]],
            [[3.9, -3, 2.1], [4.1, -3, 2.1]]
        ]
    }
    assert.equal(RuledEdgeSampling.sampleEdgePoints(edge, surface, settings).length, 7)
})
