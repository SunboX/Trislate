import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { sampleAnalyticConeEdgeSamples } from '../../../src/mesh/sampler/cone/analytic-cone-edge-samples.mjs'

const axes = { xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
const surface = { type: 'cone', origin: [0, 0, 0], ...axes, radius: 2, semiAngle: 0.3 }
const settings = { lengthUnitScale: 1, modelPrecision: 1e-7, repairPrecision: 1e-7 }

test('a circular cone edge without a transferred interval retains its polygon and working pcurve UVs', () => {
    const curve = { type: 'circle', origin: [0, 0, 1], ...axes, radius: 2 + Math.tan(0.3) }
    const positions = [0.2, 0.6, 1.1].map((parameter) => CurveGeometry.evaluatePoint(curve, parameter))
    const edge = { start: positions[0], end: positions.at(-1), curveMatchesEdgeOrientation: true, trimmedSweep: 0.9 }
    const samples = sampleAnalyticConeEdgeSamples(edge, curve, surface, positions, settings)
    assert.equal(samples.length, positions.length)
    for (const [index, sample] of samples.entries()) {
        assert.equal(sample.position, positions[index])
        assert.ok(Math.abs(sample.uv[0] - [0.2, 0.6, 1.1][index]) < 1e-14)
        assert.ok(Math.abs(sample.uv[1] - 1) < 1e-14)
        const working = WorkingUv.read(sample.uv, [1, 1 / Math.cos(0.3)])
        assert.ok(working)
        assert.ok(Math.abs(working[1] - 1 / Math.cos(0.3)) < 1e-14)
    }
})

test('a trimmed cone line keeps its stored source parameter independently of moved endpoint XYZ', () => {
    const u = 0.4
    const curve = {
        type: 'line',
        origin: [2 * Math.cos(u), 2 * Math.sin(u), 0],
        direction: [Math.sin(0.3) * Math.cos(u), Math.sin(0.3) * Math.sin(u), Math.cos(0.3)]
    }
    const domain = [0, 1.234567890123456]
    const positions = domain.map((parameter) => CurveGeometry.evaluatePoint(curve, parameter))
    positions[1] = positions[1].map((value, axis) => value + (axis === 2 ? 1e-9 : 0))
    const edge = { start: positions[0], end: positions[1], curveMatchesEdgeOrientation: true, transferredParameterRange: domain }
    const samples = sampleAnalyticConeEdgeSamples(edge, curve, surface, positions, settings)
    assert.deepEqual(
        samples.map((sample) => sample.parameter),
        domain
    )
    assert.equal(samples[1].position, positions[1])
    assert.ok(Math.abs(samples[1].uv[1] - domain[1] * Math.cos(0.3)) < 1e-14)
})
