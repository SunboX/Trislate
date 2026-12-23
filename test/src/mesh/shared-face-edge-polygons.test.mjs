import assert from 'node:assert/strict'
import test from 'node:test'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildCircularCapStep } from '../helpers/circular-cap-fixture.mjs'

/**
 * Reads the circular edge of a generated cap and hosts it on a cylinder.
 * @returns {{edge: object, surface: object, settings: object}} Arguments of the edge sampler.
 */
function createCircleOnCylinder() {
    const parameters = { radius: 2, sweep: 1.4, linearDeflection: 0.01, angularDeflection: 0.5 }
    const linked = StepEntityLinker.link(parseStep(buildCircularCapStep(parameters)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const { edges } = PlanarTopology.build(linked, semantic.roots[0].representation).faces[0].bounds[0]
    const edge = edges.find((candidate) => candidate.curveType === 'CIRCLE')
    return {
        edge,
        surface: { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: parameters.radius },
        settings: { ...parameters, usesEdgeGateMeshingSettings: true, edgeOwnerSurfaceTypes: new Map([[edge.id, new Set(['cylinder'])]]) }
    }
}

test('a face reads the polygon of an edge that it already sampled', () => {
    const { edge, surface, settings } = createCircleOnCylinder()
    const expected = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
    assert.ok(expected.length > 2)
    const sampled = RuledEdgeSampling.withFacePolygons(settings, () => {
        const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
        assert.deepEqual(points, expected)
        assert.equal(RuledEdgeSampling.recallEdgePoints(edge, surface, settings), points)
        return points
    })
    const later = RuledEdgeSampling.recallEdgePoints(edge, surface, settings)
    assert.notEqual(later, sampled)
    assert.deepEqual(later, expected)
})

test('another edge occurrence, surface or settings record gets its own polygon', () => {
    const { edge, surface, settings } = createCircleOnCylinder()
    const finer = { ...settings, linearDeflection: 0.0005, angularDeflection: 0.05 }
    RuledEdgeSampling.withFacePolygons(settings, () => {
        const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
        for (const args of [
            [{ ...edge }, surface, settings],
            [edge, { ...surface }, settings],
            [edge, surface, { ...settings }]
        ]) {
            const other = RuledEdgeSampling.recallEdgePoints(...args)
            assert.notEqual(other, points)
            assert.deepEqual(other, points)
        }
        const refined = RuledEdgeSampling.recallEdgePoints(edge, surface, finer)
        assert.ok(refined.length > points.length)
        assert.deepEqual(refined, RuledEdgeSampling.sampleEdgePoints(edge, surface, finer))
    })
})

test('nested and failed faces leave the polygons of the outer face in place', () => {
    const { edge, surface, settings } = createCircleOnCylinder()
    RuledEdgeSampling.withFacePolygons(settings, () => {
        const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
        const inner = { ...settings }
        assert.throws(
            () =>
                RuledEdgeSampling.withFacePolygons(inner, () => {
                    const own = RuledEdgeSampling.sampleEdgePoints(edge, surface, inner)
                    assert.equal(RuledEdgeSampling.recallEdgePoints(edge, surface, inner), own)
                    assert.notEqual(own, points)
                    throw new Error('face failed')
                }),
            /face failed/
        )
        assert.equal(RuledEdgeSampling.recallEdgePoints(edge, surface, settings), points)
    })
})

test('a face whose settings carry a callback samples every edge again', () => {
    const { edge, surface, settings } = createCircleOnCylinder()
    const observed = { ...settings, onSample: () => {} }
    RuledEdgeSampling.withFacePolygons(observed, () => {
        const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, observed)
        const again = RuledEdgeSampling.recallEdgePoints(edge, surface, observed)
        assert.notEqual(again, points)
        assert.deepEqual(again, points)
    })
})
