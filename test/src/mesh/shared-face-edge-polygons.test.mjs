import assert from 'node:assert/strict'
import test from 'node:test'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildCircularCapStep } from '../helpers/circular-cap-fixture.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const deflection = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }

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

test('a step samples the polygons of a face with its own copy of the settings', () => {
    const { edge, surface, settings } = createCircleOnCylinder()
    const early = { ...settings }
    assert.equal(RuledEdgeSampling.shareFacePolygons(settings, early), early)
    RuledEdgeSampling.withFacePolygons(settings, () => {
        const shared = RuledEdgeSampling.shareFacePolygons(settings, { ...settings })
        const nested = RuledEdgeSampling.shareFacePolygons(shared, { ...shared })
        const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, nested)
        for (const record of [settings, shared, nested]) {
            assert.equal(RuledEdgeSampling.recallEdgePoints(edge, surface, record), points)
        }
        // A copy from before this face and a copy of other settings belong to no step of the face.
        const foreign = RuledEdgeSampling.shareFacePolygons({ ...settings }, { ...settings })
        for (const record of [early, foreign]) {
            assert.notEqual(RuledEdgeSampling.sampleEdgePoints(edge, surface, record), points)
            assert.equal(RuledEdgeSampling.recallEdgePoints(edge, surface, settings), points)
        }
    })
})

test('a spline edge keeps the polygon of its whole length and no other samples', () => {
    const [{ face, surface, settings }] = transferFaces(WireCombinations.build('revolved spline', 'patch').bytes, deflection)
    const edges = face.bounds[0].edges.filter((edge) => edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
    assert.equal(edges.length, 2)
    for (const edge of edges) {
        const expected = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
        assert.ok(expected.length > 4)
        RuledEdgeSampling.withFacePolygons(settings, () => {
            const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings)
            const kept = RuledEdgeSampling.recallEdgePoints(edge, surface, settings)
            assert.deepEqual(kept, expected)
            assert.ok(kept.every((point, index) => point === samples[index].position))
            for (const options of [
                { repairOnly: true },
                { retainedSamples: [samples[0], samples.at(-1)] },
                { ownerSamplingSettings: settings },
                { minimumPointCount: 4 * samples.length },
                { parameterOrder: 'curve' }
            ]) {
                BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, options)
                assert.equal(RuledEdgeSampling.recallEdgePoints(edge, surface, settings), kept, JSON.stringify(Object.keys(options)))
            }
        })
    }
})

test('the check of a mesh reads the edge polygons of its sampler', (t) => {
    const recall = RuledEdgeSampling.recallEdgePoints
    const sampling = t.mock.method(RuledEdgeSampling, 'sampleEdgePoints')
    const counts = { reused: 0, sampled: 0 }
    t.mock.method(RuledEdgeSampling, 'recallEdgePoints', (edge, surface, settings) => {
        const before = sampling.mock.callCount()
        const points = recall(edge, surface, settings)
        counts[sampling.mock.callCount() === before ? 'reused' : 'sampled'] += 1
        assert.deepEqual(points, RuledEdgeSampling.sampleEdgePoints(edge, surface, settings))
        return points
    })
    const kinds = ['patch', 'wide patch', 'patch with a hole', 'band with a seam']
    for (const [support, wires] of WireCombinations.list().filter(([, name]) => kinds.includes(name))) {
        const [{ face, settings }] = transferFaces(WireCombinations.build(support, wires).bytes, deflection)
        Object.assign(counts, { reused: 0, sampled: 0 })
        assert.ok(SurfaceSampler.sample(face, settings).indices.length > 0, `${support}, ${wires}`)
        // Without the shared descriptions of an import, the wire of a spline surface has another surface object than the face.
        if (wires !== 'patch with a hole' && !support.startsWith('spline')) {
            assert.ok(counts.reused >= 4, `${support}, ${wires}`)
            assert.equal(counts.sampled, 0, `${support}, ${wires}`)
        }
    }
})
