import { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/eligibility.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


test('projected periodic pcurves preserve the sampling lattice used for interpolation', () => {
    const first = Math.PI / 2
    const last = Math.PI - 2e-15
    const curve = {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: [[1, 0, 0], [1, 1, 0.2], [0, 1, 0.8], [0, 1, 1]],
        knotVector: [first, first, first, first, last, last, last, last],
        weights: null,
        domain: [first, last]
    }
    const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 1 }
    const evaluation = ProjectedCurveOnSurface.buildEvaluation(curve, surface)
    assert.ok(evaluation)
    // Curve point sampling divides once before multiplying
    // each sample index. These parameters become the retained 2D B-spline interpolation knots.
    const delta = (last - first) / 22
    const expected = Array.from({ length: 23 }, (_, index) => index === 0 ? first : index === 22 ? last : first + index * delta)
    assert.deepEqual([...new Set(evaluation.pcurve.knotVector)], expected)
})

test('cylinder projected endpoints use the natural iso-line distance test before interpolation', () => {
    const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 1 }
    for (const [offset, expectedOnIso] of [[4e-8, true], [2e-7, false]]) {
        const curve = {
            type: 'bspline_curve', degree: 3,
            controlPoints: [[0, 1, 0], [0.5, 1, 0.2], [1, 0.5, 0.8], [1, offset, 1]],
            knotVector: [0, 0, 0, 0, 1, 1, 1, 1], weights: null, domain: [0, 1]
        }
        const evaluation = ProjectedCurveOnSurface.buildEvaluation(curve, surface)
        assert.ok(evaluation)
        const endpoint = evaluation.pcurve.controlPoints.at(-1)
        assert.equal(endpoint[0] === 0, expectedOnIso)
        assert.equal(endpoint[1], 1)
    }
})

test('generated cylinder line pcurves retain the previous projected endpoint periodic branch', async () => {
    const { CylinderEndpointPcurve } = await import('../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs')
    const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 1 }
    const curve = { type: 'line', origin: [1, -1e-15, 0], direction: [0, 0, 1] }
    const pcurve = CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, [0, 1], { endpointProjectionSeeds: [[0, 0], null] })
    assert.equal(pcurve.origin[0], 0)
})

test('projected cylinder pcurves normalize their angular branch before interpolation', () => {
    const curve = {
        type: 'bspline_curve', degree: 3,
        controlPoints: [[0, -1, 0], [0.5, -1, 0.2], [1, -0.5, 0.8], [1, 0, 1]],
        knotVector: [0, 0, 0, 0, 1, 1, 1, 1], weights: null, domain: [0, 1]
    }
    const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 1 }
    const evaluation = ProjectedCurveOnSurface.buildEvaluation(curve, surface)
    assert.equal(evaluation.pcurve.controlPoints[0][0], Math.PI * 1.5)
})

test('projected periodic jumps wrap parameters into the centered interval', async () => {
    const { unwrapProjectedPeriodicAnalyticPcurveUvs } = await import('../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs')
    const previous = 6.2
    const lower = previous - Math.PI
    const upper = previous + Math.PI
    const period = upper - lower
    const expected = Math.max(lower, period * Math.ceil(lower / period))
    const actual = unwrapProjectedPeriodicAnalyticPcurveUvs([{ uv: [previous, 0] }, { uv: [0, 1] }], [true, false])
    assert.deepEqual(actual, [[previous, 0], [expected, 1]])
})
