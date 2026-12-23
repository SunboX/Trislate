import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StoredPcurveParameters } from '../../../src/mesh/sampler/pcurves/stored/parameters.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const TAU = 2 * Math.PI
const radius = 2.5

/** Cylinder around the Z axis. Its first parameter is the angle and its second one the height. */
const cylinder = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius }

/**
 * Describes a straight pcurve from one side of the seam to the other.
 * @param {number[]} us First and last angle.
 * @returns {object} Linear spline whose parameters are those of the circle.
 */
function writePcurve(us) {
    return {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: us.map((u) => [u, 1]),
        knotVector: [0, 0, TAU, TAU],
        domain: [0, TAU]
    }
}

test('the direction of a closed edge decides about the order of its stored pcurve', () => {
    const point = [radius, 0, 1]
    for (const us of [
        [0, TAU],
        [TAU, 0]
    ]) {
        const pcurve = writePcurve(us)
        // Both ends are the same point, so their distances cannot tell the direction.
        for (const [curveMatchesEdgeOrientation, expected] of [
            [true, [0, TAU]],
            [undefined, [0, TAU]],
            [false, [TAU, 0]]
        ]) {
            const edge = { start: point, end: point, curveMatchesEdgeOrientation }
            assert.deepEqual(StoredPcurveParameters.resolvePcurveDomainInEdgeOrder(edge, cylinder, pcurve, {}), expected)
        }
    }
})

test('the ends of an open edge decide about the order of its stored pcurve', () => {
    const pcurve = writePcurve([0.4, 2.1])
    const [start, end] = [0.4, 2.1].map((angle) => [radius * Math.cos(angle), radius * Math.sin(angle), 1])
    for (const curveMatchesEdgeOrientation of [true, false]) {
        const read = (edge) =>
            StoredPcurveParameters.resolvePcurveDomainInEdgeOrder({ ...edge, curveMatchesEdgeOrientation }, cylinder, pcurve, {})
        assert.deepEqual(read({ start, end }), [0, TAU])
        assert.deepEqual(read({ start: end, end: start }), [TAU, 0])
    }
})

test('a stored pcurve keeps its range when both ends of a closed edge project to one end of it', () => {
    // A spline surface closes at a seam. Its first and its last parameter are the same place, so a projection finds one of them only.
    const [{ surface }] = transferFaces(WireCombinations.build('spline cylinder', 'band').bytes)
    const [us, vs] = [surface.uDomain, surface.vDomain]
    const height = 0.5 * (vs[0] + vs[1])
    const [x, y, z] = AnalyticGeometry.evaluateSurface(surface, [us[0], height]).position
    const size = Math.hypot(x, y)
    const xAxis = [x / size, y / size, 0]
    const circle = { type: 'circle', origin: [0, 0, z], xAxis, yAxis: [-xAxis[1], xAxis[0], 0], zAxis: [0, 0, 1], radius: size }
    for (const range of [
        [0, TAU],
        [TAU, 0]
    ]) {
        const pcurve = { ...writePcurve(us), controlPoints: us.map((u) => [u, height]) }
        const result = StoredPcurveParameters.resolveMatchingDomainPcurveDomain({}, surface, pcurve, circle, range, range, {})
        assert.deepEqual(result, range)
    }
})
