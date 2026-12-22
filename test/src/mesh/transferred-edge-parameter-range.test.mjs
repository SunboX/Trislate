import { RuledWireLoops } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/wire-loop-sampling.mjs'
import { TransferredEdgeRange } from '../../../src/brep/transfer/transferred-edge-parameter-range.mjs'
import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { PcurveRailSampling } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-sampling.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CircleSampleParameters } from '../../../src/mesh/sampler/sampling/circular-sample-parameters.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { samplePlanarBoundWire } from '../helpers/planar-wire-samples.mjs'

const curve = {
    type: 'bspline_curve', degree: 3,
    controlPoints: [[0, 0, 0], [1, 3, 0], [2, -2, 0], [3, 0, 0]],
    knotVector: [0, 0, 0, 0, 1, 1, 1, 1], domain: [0, 1], weights: null
}

test('planar classifier UVs retain reference line intervals independently of topology vertices and STEP vector magnitudes', () => {
    const corners = [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]]
    const edges = corners.map((corner, index) => {
        const next = corners[(index + 1) % corners.length]
        const direction = next.map((value, axis) => value - corner[axis])
        return {
            id: index + 1,
            curveType: 'LINE',
            curve: { name: 'LINE', linkedArgs: ['',
                { name: 'CARTESIAN_POINT', linkedArgs: ['', corner] },
                { name: 'VECTOR', linkedArgs: ['', { name: 'DIRECTION', linkedArgs: ['', direction] }, 7] }
            ] },
            curveMatchesEdgeOrientation: true,
            transferredParameterRange: [0, 2],
            start: corner.map((value, axis) => value + (axis === 0 ? 5 : 0)),
            end: next.map((value, axis) => value + (axis === 0 ? 5 : 0))
        }
    })
    const bound = { edges, sameSense: true }
    const face = { bounds: [bound], sameSense: true }
    for (const samples of [RuledWireLoops.sampleLoop(bound, surface, settings), samplePlanarBoundWire(face, bound, surface, settings)]) {
        assert.deepEqual(samples.map(({ uv }) => uv), corners.map((corner) => corner.slice(0, 2)))
        assert.deepEqual(samples.map(({ position }) => position), edges.map((edge) => edge.start))
        assert.equal(samples.edgeSampleChains.length, edges.length)
        assert.ok(samples.edgeSampleChains.every((chain) => chain.length === 2))
        assert.ok(!Object.keys(samples).includes('edgeSampleChains'))
    }
})

test('retained parameter access rejects malformed intervals and does not mutate transfer data', () => {
    for (const range of [null, [1], [1, 0], [0, NaN], [0, Infinity]]) {
        assert.equal(TransferredEdgeRange.resolveEdgeParameterRange({ transferredParameterRange: range }), null)
    }
    const edge = { transferredParameterRange: [0.2, 0.4], curveMatchesEdgeOrientation: false }
    assert.deepEqual(TransferredEdgeRange.resolveEdgeParameterRange(edge), [0.4, 0.2])
    assert.deepEqual(TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve'), [0.2, 0.4])
    assert.deepEqual(edge.transferredParameterRange, [0.2, 0.4])
})

test('cut circular intervals retain their parameters even when topology endpoints have moved', () => {
    const circle = { name: 'CIRCLE', linkedArgs: ['', {
        name: 'AXIS2_PLACEMENT_3D', linkedArgs: ['',
            { name: 'CARTESIAN_POINT', linkedArgs: ['', [0, 0, 0]] },
            { name: 'DIRECTION', linkedArgs: ['', [0, 0, 1]] },
            { name: 'DIRECTION', linkedArgs: ['', [1, 0, 0]] }
        ]
    }, 1] }
    for (const forward of [true, false]) {
        const edge = { id: 99, curveType: 'CIRCLE', curve: circle,
            curveMatchesEdgeOrientation: forward, transferredParameterRange: [0.2, 1.2], start: [3, 0, 0], end: [-3, 0, 0] }
        const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
        const descriptor = AnalyticGeometry.describeCurve(circle)
        const parameters = points.map((point) => CircleSampleParameters.getRetainedParameter(point, descriptor))
        assert.equal(parameters[0], forward ? 0.2 : 1.2)
        assert.equal(parameters.at(-1), forward ? 1.2 : 0.2)
        assert.ok(parameters.every((parameter) => parameter >= 0.2 && parameter <= 1.2))
        assert.deepEqual(points[0], edge.start)
        assert.deepEqual(points.at(-1), edge.end)
        assert.ok(points.slice(1, -1).every((point) => point[1] > 0))
    }
})
const surface = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
const settings = { linearDeflection: 0.01, angularDeflection: 0.35 }

for (const forward of [true, false]) {
    test(`retained reference edge parameters survive moved topological vertices in ${forward ? 'forward' : 'reverse'} traversal`, () => {
        const edge = {
            id: 1, curveType: 'B_SPLINE_CURVE_WITH_KNOTS', curve: {
                name: 'B_SPLINE_CURVE_WITH_KNOTS', linkedArgs: ['', 3, curve.controlPoints.map((point) => ({
                    name: 'CARTESIAN_POINT', linkedArgs: ['', point]
                })), '.UNSPECIFIED.', '.F.', '.F.', [4, 4], [0, 1]]
            }, start: [0, 0, 0], end: [3, 0, 0],
            curveMatchesEdgeOrientation: forward, transferredParameterRange: [0.2, 0.4]
        }
        assert.deepEqual(PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings), [0.2, 0.4])
        const samples = PcurveRailSampling.sampleBsplineEdgeSamplesFromEvaluation(edge, curve, surface, settings, {
            evaluateUv: (parameter) => BsplineCurve.evaluatePoint(curve, parameter).slice(0, 2)
        })
        assert.ok(samples.length > 2)
        assert.equal(samples[0].parameter, forward ? 0.2 : 0.4)
        assert.equal(samples.at(-1).parameter, forward ? 0.4 : 0.2)
        assert.ok(samples.every(({ parameter }) => parameter >= 0.2 && parameter <= 0.4))
        // Edge discretization keeps the topological XYZ and the tessellator parameter separately.
        assert.deepEqual(samples[0].position, edge.start)
        assert.deepEqual(samples.at(-1).position, edge.end)
        assert.deepEqual(samples[0].uv, BsplineCurve.evaluatePoint(curve, samples[0].parameter).slice(0, 2))
        assert.deepEqual(RuledEdgeSampling.sampleEdgePoints(edge, surface, settings), samples.map(({ position }) => position))
        for (const sample of samples.slice(1, -1)) {
            assert.deepEqual(sample.position, BsplineCurve.evaluatePoint(curve, sample.parameter))
        }
    })
}
