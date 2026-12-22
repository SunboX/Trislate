import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE
const placement = { origin: [2, -3, 4], xAxis: [1, 0, 0], zAxis: [0, 0, 1] }

test('reference analytic projection diagnostics separate torus local coordinates and UV parameters', async () => {
    const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const result = reference.TraceAnalyticSurfaceParameters({
        surface: { type: 'torus', ...placement, majorRadius: 3, minorRadius: 1 },
        points: [
            [6, -3, 4],
            [5, -3, 5],
            [4, -3, 4],
            [5, -3, 3]
        ]
    })
    assert.equal(result.success, true)
    assert.deepEqual(
        result.samples.map((sample) => sample.localPoint),
        [
            [4, 0, 0],
            [3, 0, 1],
            [2, 0, 0],
            [3, 0, -1]
        ]
    )
    assert.deepEqual(
        result.samples.map((sample) => sample.rawUv),
        [
            [0, 0],
            [0, Math.PI / 2],
            [0, Math.PI],
            [0, 1.5 * Math.PI]
        ]
    )
    assert.deepEqual(
        result.samples.map((sample) => sample.analysisUv),
        result.samples.map((sample) => sample.rawUv)
    )
})

test('reference analytic projection diagnostics expose the constructed frame and sphere parameters', async () => {
    const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const result = reference.TraceAnalyticSurfaceParameters({
        surface: { type: 'sphere', ...placement, radius: 2 },
        points: [
            [4, -3, 4],
            [2, -1, 4],
            [2, -3, 6]
        ]
    })
    assert.equal(result.success, true)
    assert.deepEqual(result.surface.origin, placement.origin)
    assert.deepEqual(result.surface.xAxis, [1, 0, -0])
    assert.deepEqual(result.surface.zAxis, placement.zAxis)
    assert.deepEqual(
        result.samples.map((sample) => sample.rawUv),
        [
            [0, 0],
            [Math.PI / 2, 0],
            [0, Math.PI / 2]
        ]
    )
})

test('reference analytic projection diagnostics reject invalid descriptors without projection', async () => {
    const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const valid = { surface: { type: 'torus', ...placement, majorRadius: 3, minorRadius: 1 }, points: [[6, -3, 4]] }
    for (const input of [
        null,
        {},
        { ...valid, points: [] },
        { ...valid, points: [[Infinity, 0, 0]] },
        { ...valid, surface: { ...valid.surface, minorRadius: -1 } },
        { ...valid, surface: { ...valid.surface, zAxis: [0, 0, 0] } },
        { ...valid, precision: -1 }
    ]) {
        assert.equal(reference.TraceAnalyticSurfaceParameters(input).success, false)
    }
})

test('reference circle projection diagnostics preserve ordinary endpoint-cache continuation', async () => {
    const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const surface = { type: 'sphere', origin: [2, -3, 4], xAxis: [1, 0, 0], zAxis: [0, 0, 1], radius: 2.3 }
    const latitude = 0.31
    const curve = {
        origin: [2, -3, 4 + surface.radius * Math.sin(latitude)],
        xAxis: [1, 0, 0],
        zAxis: [0, 0, 1],
        radius: surface.radius * Math.cos(latitude),
        domain: [Math.PI, 2 * Math.PI]
    }
    const input = { surface, curve, seedDomain: [0, Math.PI], points: [[0, 0, 0]], parameters: curve.domain, precision: 1e-7 }
    const result = reference.TraceAnalyticSurfaceParameters(input)
    assert.equal(result.success, true)
    assert.equal(result.type, 'bspline_curve')
    assert.equal(result.uvs.length, input.parameters.length)
    assert.ok(result.poles.length > result.degree)
    assert.equal(result.trace.edges.length, 1)
    assert.ok(result.trace.edges[0].interpolationSamples.length > 0)
    for (const invalid of [
        { ...input, curve: { ...curve, radius: -1 } },
        { ...input, curve: { ...curve, domain: [1, 0] } },
        { ...input, curve: { ...curve, xAxis: [0, 0, 0] } },
        { ...input, seedDomain: [1, 0] },
        { ...input, parameters: [Infinity] }
    ])
        assert.equal(reference.TraceAnalyticSurfaceParameters(invalid).success, false)
})

test('reference analytic diagnostics project B-spline descriptors through their distinct dispatch branch', async () => {
    const reference = await require(referenceModulePath)({ print() {}, printErr() {} })
    const result = reference.TraceAnalyticSurfaceParameters({
        surface: { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1], radius: 2 },
        curve: {
            degree: 3,
            controlPoints: [
                [2, 0, 0],
                [2, 0, 1],
                [2, 0, 2],
                [2, 0, 3]
            ],
            knots: [0, 1],
            multiplicities: [4, 4],
            domain: [0, 1]
        },
        points: [[2, 0, 0]],
        parameters: [0, 0.5, 1],
        precision: 1e-7
    })
    assert.equal(result.success, true)
    assert.equal(result.type, 'bspline_curve')
    assert.deepEqual(result.uvs, [
        [0, 0],
        [0, 1.5],
        [0, 3]
    ])
    assert.equal(result.trace.edges.length, 1)
})
