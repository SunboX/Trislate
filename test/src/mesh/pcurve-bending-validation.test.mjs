import { PcurveWireHealing } from '../../../src/mesh/sampler/pcurves/wire-healing.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('reference line-pcurve bending converts the trimmed line and updates every retained parameter', () => {
    const curves = [
        { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0], domain: [0, 2] },
        { type: 'line', origin: [2, 2, 0], direction: [-1, 0, 0], domain: [0, 2] }
    ]
    const chains = curves.map((pcurve) => ({
        samples: [0, 1, 2].map((parameter) => ({
            position: [parameter, 0, 0],
            uv: pcurve.origin.slice(0, 2).map((value, axis) => value + parameter * pcurve.direction[axis]),
            parameter,
            pcurve
        }))
    }))
    const healed = PcurveWireHealing.averageCoincidentBoundaryChainJunctionUvs(chains)
    // Pcurve endpoint adjustment converts a trimmed 2D line to a degree-one B-spline and
    // sets its endpoint poles. Subsequent tessellation evaluates the changed curve.
    assert.deepEqual(healed.map(({ samples }) => samples.map(({ uv }) => uv)), [
        [[0, 1], [1, 1], [2, 1]],
        [[2, 1], [1, 1], [0, 1]]
    ])
    for (const { samples } of healed) {
        assert.equal(samples[0].pcurve.type, 'bspline_curve')
        assert.equal(samples[0].pcurve.degree, 1)
        assert.ok(samples.every((sample) => sample.pcurve === samples[0].pcurve))
    }
    assert.deepEqual(curves.map(({ origin }) => origin), [[0, 0, 0], [2, 2, 0]], 'source pcurves stay immutable')
})

test('reference pcurve gap repair validates 3D deviation before bending endpoint poles', async () => {
    const surface = {
        type: 'bspline_surface', uDegree: 1, vDegree: 1, uDomain: [0, 1], vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1], vKnotVector: [0, 0, 1, 1],
        controlPoints: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]]
    }
    const vertices = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]
    const edges = vertices.map((start, index) => {
        const end = vertices[(index + 1) % vertices.length]
        return {
            id: index + 1, start, end, startVertexId: index, endVertexId: (index + 1) % vertices.length,
            curveMatchesEdgeOrientation: true,
            curve: { name: 'LINE', linkedArgs: ['',
                { name: 'CARTESIAN_POINT', linkedArgs: ['', start] },
                { name: 'VECTOR', linkedArgs: ['', { name: 'DIRECTION', linkedArgs: ['', end.map((value, axis) => value - start[axis])] }, 1] }
            ] }
        }
    })
    const chains = edges.map((edge, index) => {
        const first = edge.start.slice(0, 2)
        const last = edge.end.slice(0, 2)
        if (index === 0) last[1] += 0.0004
        const pcurve = index === 0
            ? { type: 'bspline_curve', degree: 2, controlPoints: [[...first, 0], [0.5, 0.01, 0], [...last, 0]],
                knotVector: [0, 0, 0, 1, 1, 1], domain: [0, 1] }
            : { type: 'bspline_curve', degree: 1,
                controlPoints: [[...first, 0], [...last, 0]], knotVector: [0, 0, 1, 1], domain: [0, 1] }
        return [
            { position: edge.start, uv: first, parameter: 0, pcurve },
            { position: edge.end, uv: last, parameter: 1, pcurve }
        ]
    })
    const settings = { modelPrecision: 0.001, vertexToleranceById: new Map(), edgeToleranceById: new Map() }
    const healed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(chains, edges, surface, settings)
    // Wire repair increases the vertex tolerance. The bent pcurves fail the stricter
    // same-parameter deviation check, so their original poles and sampled UVs are preserved.
    assert.equal(healed.fixedJunctionCount, 0)
    assert.deepEqual(healed.chains.map((chain) => chain.map(({ uv }) => uv)), chains.map((chain) => chain.map(({ uv }) => uv)))
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const resolution = reference.TraceBSplineSurfaceNewton({
        surface: {
            uDegree: 1, vDegree: 1, uKnots: [0, 1], vKnots: [0, 1],
            uMultiplicities: [2, 2], vMultiplicities: [2, 2], controlPoints: surface.controlPoints
        },
        point: [0, 0, 0], seedUv: [0.5, 0.5], precision: 1e-7, traceResolution: true
    })
    assert.equal(resolution.success, true)
    // Wire gap detection converts the UV gap using the reference surface resolution;
    // Wire gap repair retains 1.001 times that value for the next shared owner.
    const expectedTolerance = 1.001 * 1e-7 * 0.0004 / (2 * Math.max(resolution.uResolution, resolution.vResolution))
    assert.ok(Math.abs(settings.vertexToleranceById.get(1) - expectedTolerance) < 1e-15)
    assert.equal(settings.edgeToleranceById.size, 0, 'a tolerance-only repair leaves both edge tolerances unchanged')
    const repeated = PcurveWireHealing.fixOrderedLackingPcurveJunctions(chains, edges, surface, settings)
    assert.equal(repeated.fixedJunctionCount, 0)
    assert.deepEqual(repeated.chains.map((chain) => chain.map(({ uv }) => uv)), chains.map((chain) => chain.map(({ uv }) => uv)))
})
