import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { PcurveRailSampling } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-sampling.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createClosedBsplineTrimFixture } from '../helpers/closed-bspline-trim-fixture.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { resolveEdgeEndpointDeflectionSettings } from '../../../src/mesh/sampler/sampling/edge-endpoint-deflection.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const settings = { linearDeflection: 0.01, angularDeflection: 0.5, minimumCurveLength: 0.001 }

/** Reads the transferred B-spline and its planar support from a single-face STEP fixture. */
function readSplineEdge(source) {
    const linked = StepEntityLinker.link(parseStep(source))
    const representation = SemanticDocumentBuilder.build(linked).roots[0].representation
    const [face] = PlanarTopology.build(linked, representation, { fixPlanarIntersections: false }).faces
    const edge = face.bounds[0].edges.find((candidate) => AnalyticGeometry.describeCurve(candidate.curve).type === 'bspline_curve')
    return { edge, curve: AnalyticGeometry.describeCurve(edge.curve), surface: AnalyticGeometry.describeSurface(face.surface.entity) }
}

test('retained curve endpoint gaps raise reference edge deflection before tangential discretization', async () => {
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {}, printErr: () => {}
    })
    // In the XY plane the cubic is (3t, 6t(1-t)). X fixes both trim parameters uniquely,
    // and each vertex's Z coordinate is exactly its perpendicular distance from the curve.
    const poles = [[0, 0, 0], [1, 2, 0], [2, 2, 0], [3, 0, 0]]
    const range = [0, 1]
    for (const offsets of [[0.125, 0.0625], [0.0625, 0.125]]) {
        const vertices = range.map((t, index) => [3 * t, 6 * t * (1 - t), offsets[index]])
        const fixture = createPlanarWireFixture(vertices, [[0, 1]], { edgeCurves: [{ type: 'bspline', poles }] })
        const { edge, curve, surface } = readSplineEdge(new TextDecoder().decode(fixture.bytes))
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: settings.linearDeflection }
        const reference = referenceBuild.ReadStepFileWithTrace(fixture.bytes, parameters, { edgeIds: [edge.id], traceFullShape: true, traceOnly: true })
        assert.equal(reference.success, true)
        const expected = reference.trace.edges.find((candidate) => candidate.edgeId === edge.id)
        const adjusted = resolveEdgeEndpointDeflectionSettings(edge, curve, settings, range)
        assert.equal(adjusted.linearDeflection, Math.max(...offsets))
        assert.equal(adjusted.linearDeflection, expected.edgeDeflection)
        assert.equal(adjusted.minimumCurveLength, settings.minimumCurveLength)
        const samples = PcurveRailSampling.sampleBsplineEdgeSamplesFromEvaluation(edge, curve, surface, settings)
        assert.deepEqual(samples.map((sample) => sample.parameter), expected.finalParameters)
        assert.deepEqual(samples[0].position, vertices[0])
        assert.deepEqual(samples.at(-1).position, vertices[1])
    }
})

test('an edge trimmed across a closed spline seam retains its requested deflection in either direction', () => {
    for (const gap of [0, 1e-5]) {
        for (const sameSense of [true, false]) {
            const fixture = createClosedBsplineTrimFixture(gap, sameSense)
            const { edge, curve } = readSplineEdge(fixture.source)
            const parameters = sameSense ? [0.8, 1.3] : [1.3, 0.8]
            for (const [index, parameter] of parameters.entries()) {
                const point = BsplineCurve.evaluatePoint(curve, parameter)
                const distance = Math.hypot(...point.map((coordinate, axis) => coordinate - fixture.points[index][axis]))
                assert.ok(distance < 1e-12, `trimmed endpoint differs from its vertex by ${distance}`)
            }
            assert.equal(resolveEdgeEndpointDeflectionSettings(edge, curve, settings), settings)
        }
    }
})

test('endpoint deflection preserves the original settings when the requested budget covers the curve gap', () => {
    const curve = { type: 'line', origin: [0, 0, 0], direction: [7, 0, 0] }
    const edge = { start: [0, 0.001, 0], end: [2, 0.001, 0], transferredParameterRange: [0, 2] }
    const settings = { linearDeflection: 0.01, minimumCurveLength: 0.001 }
    assert.equal(resolveEdgeEndpointDeflectionSettings(edge, curve, settings), settings)
})
