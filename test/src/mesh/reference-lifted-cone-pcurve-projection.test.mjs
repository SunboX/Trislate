import { LiftedRuledPcurve } from '../../../src/brep/pcurves/lifted-ruled-pcurve-projection.mjs'
import { ConeRange } from '../../../src/mesh/sampler/bands/conical/cone-range.mjs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { buildStoredConePcurve } from '../../../src/mesh/sampler/cone/stored-pcurve.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })

for (const descriptor of [
    { degree: 3, poles: [[0, 6], [6, 6], [18, 6], [36, 6], [54, 6], [72, 6], [90, 6], [108, 6], [126, 6], [144, 6], [162, 6], [174, 6], [180, 6]], radius: 0, angle: Math.PI / 6, parameter: 0.017453292519943295 },
    { degree: 2, poles: [[0.2, 1.7], [9.3, 3.2], [19.7, 5.8]], radius: 2.3, angle: 0.37, parameter: 0.43 },
    { degree: 3, poles: [[-2.7, -1.2], [4.1, 0.7], [12.4, 3.1], [23.2, 6.9]], radius: 4.7, angle: 0.28, parameter: 0.61, rotated: true }
]) {
    test(`lifted cone pcurve projection retains reference extrema under ${JSON.stringify(descriptor)}`, async () => {
        const knots = descriptor.poles.length === descriptor.degree + 1
            ? [0, 1]
            : Array.from({ length: descriptor.poles.length - descriptor.degree + 1 }, (_, index) => index / (descriptor.poles.length - descriptor.degree))
        const multiplicities = knots.map((unused, index) => index === 0 || index === knots.length - 1 ? descriptor.degree + 1 : 1)
        const curve = {
            type: 'bspline_curve', degree: descriptor.degree, controlPoints: descriptor.poles.map((point) => [...point, 0]),
            domain: [0, 1], weights: null, knotVector: knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
        }
        const surface = {
            type: 'cone', radius: descriptor.radius, semiAngle: descriptor.angle, origin: [17.3, -4.1, 8.7],
            xAxis: descriptor.rotated ? [0, 1, 0] : [1, 0, 0],
            yAxis: descriptor.rotated ? [0, 0, 1] : [0, 1, 0],
            zAxis: descriptor.rotated ? [1, 0, 0] : [0, 0, 1]
        }
        const { BsplineCurve } = await import('../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs')
        const target = ConeRange.evaluatePoint(surface, BsplineCurve.evaluateParametricPosition(curve, descriptor.parameter))
        const expected = (await referencePromise).TracePlanarCurveProjection({
            curve: { ...curve, controlPoints: descriptor.poles, knots, multiplicities }, support: surface,
            point: target, lower: 0, upper: 1, precision: 1e-7
        })
        assert.equal(expected.success, true)
        const actual = LiftedRuledPcurve.projectEndpoints(curve, surface, [target], 1e-7)[0]
        assert.ok(actual)
        assert.ok(Math.abs(actual.parameter - expected.parameter) < 1e-12)
        assert.ok(Math.hypot(...actual.point.map((value, axis) => value - expected.projectedPoint[axis])) < 1e-10)
    })
}

test('stored cone pcurves validate endpoint correspondence after sorting projected parameters', () => {
    const angle = 0.4
    const height = 4 * Math.cos(angle)
    const surface = { type: 'cone', radius: 0, semiAngle: angle, origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    const curve = {
        name: 'CIRCLE', linkedArgs: ['', {
            name: 'AXIS2_PLACEMENT_3D', linkedArgs: ['', point([0, 0, height]), direction([0, 0, 1]), direction([1, 0, 0])]
        }, 4 * Math.sin(angle)]
    }
    for (const reversed of [false, true]) {
        const poles = [[0, height], [Math.PI, height]]
        if (reversed) poles.reverse()
        const edge = { curve, pcurve: { curve: {
            name: 'B_SPLINE_CURVE_WITH_KNOTS', linkedArgs: ['', 1, poles.map(point), '.UNSPECIFIED.', '.F.', '.F.', [2, 2], [0, 1], '.UNSPECIFIED.']
        } } }
        // Pcurve validation compares the sorted pcurve endpoints
        // with the ends of the 3D curve, so a non-closed reversed B-spline is discarded.
        const actual = buildStoredConePcurve(edge, surface, { lengthUnitScale: 1, modelPrecision: 1e-7 }, [0, Math.PI])
        assert.equal(actual === null, reversed)
    }
})

/** Creates a minimal STEP Cartesian point entity for code-owned transfer controls. */
function point(coordinates) {
    return { name: 'CARTESIAN_POINT', linkedArgs: ['', coordinates] }
}

/** Creates a minimal STEP direction entity for code-owned transfer controls. */
function direction(coordinates) {
    return { name: 'DIRECTION', linkedArgs: ['', coordinates] }
}
