import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { CylinderBoundaryPcurves } from '../../../src/mesh/sampler/cylinder/boundary-pcurve-endpoints.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


/** Builds a parameterized synthetic line pcurve chain. */
function lineChain(origin, direction, parameters) {
    const pcurve = { type: 'line', origin: [...origin, 0], direction: [...direction, 0] }
    return parameters.map((parameter) => ({
        position: [0, 0, 0],
        parameter,
        pcurve,
        uv: StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
    }))
}

test('period placement translates pcurve coefficients before evaluating retained parameters', () => {
    const angle = Math.PI / 2
    const samples = [0, angle / 8, angle / 4, angle / 2, angle]
    const chains = [
        lineChain([0, 0], [1, 0], samples),
        lineChain([angle, 0], [0, 1], [0, 0.7]),
        lineChain([angle, 0.7], [-1, 0], [0, angle]),
        lineChain([Math.PI * 2, 0.7], [0, -1], [0, 0.7])
    ]
    const actual = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(chains)
    assert.deepEqual(actual[0].map((sample) => sample.uv), samples.map((parameter) => [parameter, 0]))
    assert.deepEqual(actual[3].map((sample) => sample.uv), [[0, 0.7], [0, 0]])
    assert.deepEqual(chains[0].map((sample) => sample.uv), samples.map((parameter) => [parameter, 0]))
})

test('reference wire period placement preserves a complete pcurve interval', () => {
    const period = Math.PI * 2
    const chains = [
        lineChain([0, 0], [1, 0], [0, Math.PI, period]),
        lineChain([period, 0], [0, 1], [0, 1]),
        lineChain([period, 1], [-1, 0], [0, Math.PI, period]),
        lineChain([0, 1], [0, -1], [0, 1])
    ]
    const actual = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(chains)
    assert.equal(Math.abs(actual[0].at(-1).uv[0] - actual[0][0].uv[0]), period)
    assert.equal(Math.abs(actual[2].at(-1).uv[0] - actual[2][0].uv[0]), period)
})

test('the second periodic axis translates stored line coefficients before sampling', () => {
    const angle = Math.PI / 2
    const parameters = [0, angle / 8, angle / 4, angle / 2, angle]
    const chains = [
        lineChain([0, 0], [1, 0], [0, 0.7]),
        lineChain([0.7, 0], [0, 1], [0, angle]),
        lineChain([0.7, angle], [-1, 0], [0, 0.7]),
        lineChain([0, Math.PI * 2 + angle], [0, -1], parameters)
    ]
    const actual = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(chains, 1)
    assert.deepEqual(actual[3].map((sample) => sample.uv), parameters.map((parameter) => [0, angle - parameter]))
    assert.equal(actual[3][0].pcurve.origin[1], angle)
    assert.equal(chains[3][0].pcurve.origin[1], Math.PI * 2 + angle)
})

test('a continuous periodic wire keeps its branch when only a spline midpoint crosses the natural range', () => {
    const pcurve = {
        type: 'bspline_curve',
        degree: 2,
        knotVector: [0, 0, 0, 1, 1, 1],
        domain: [0, 1],
        controlPoints: [[5, 7, 0], [10, 7.5, 0], [7.5, 8, 0]]
    }
    const curve = pcurve.controlPoints
    const spline = [0, 1].map((parameter) => ({ pcurve, parameter, uv: curve[2 * parameter].slice(0, 2) }))
    const wire = [spline, lineChain([7.5, 8], [-2.5, -1], [0, 1])]
    const cylinder = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(wire)
    assert.equal(cylinder[0][0].pcurve, pcurve)
    // The V junctions lie outside the torus's natural range. Reference then
    // centers from both coordinates of the actual first and midpoint box.
    const torus = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(wire, [0, 1])
    const period = 2 * Math.PI
    assert.deepEqual(torus[0][0].pcurve.controlPoints, curve.map(([u, v, z]) => [u - period, v - period, z]))
    assert.deepEqual(torus[1][0].pcurve.origin, [7.5 - period, 8 - period, 0])
})

test('temporary seam probes preserve translated coordinates while mesh samples retain transferred units', () => {
    const scale = [1, 25.4]
    const line = { type: 'line', origin: [0.27, -1.3, 0], direction: [1, 0, 0], domain: [0, 1] }
    const spline = {
        type: 'bspline_curve', degree: 2, knotVector: [0, 0, 0, 1, 1, 1], domain: [0, 1],
        controlPoints: [[0.17, 0.31, 0], [0.93, 1.27, 0], [-0.61, 3.14, 0]], weights: [1.1, 0.8, 1.3]
    }
    for (const working of [line, spline]) {
        const pcurve = { ...working, workingUnitPcurve: working, parameterScaleFactor: scale }
        /** Creates externally owned sample records sharing a borrowed curve. */
        const chain = () => [0, 0.19, 0.77, 1].map((parameter) => ({ pcurve, parameter, uv: [0, 0] }))
        const mesh = chain()
        const query = chain()
        for (const shift of [2 * Math.PI, -2 * Math.PI]) {
            CylinderBoundaryPcurves.translateOrderedPcurveChain(mesh, shift)
            CylinderBoundaryPcurves.translateOrderedPcurveChain(query, shift, 0, false)
            for (let i = 0; i < mesh.length; i += 1) {
                assert.deepEqual(mesh[i].uv, query[i].uv)
                assert.deepEqual(mesh[i].pcurve, query[i].pcurve)
                const retained = WorkingUv.read(mesh[i].uv, scale)
                assert.ok(retained)
                assert.deepEqual(retained.map((value, axis) => value / scale[axis]), query[i].uv)
                assert.equal(WorkingUv.read(query[i].uv, scale), null)
            }
        }
        assert.notEqual(mesh[0].pcurve, pcurve)
        assert.notEqual(query[0].pcurve, pcurve)
    }
})
