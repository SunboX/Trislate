import { ExtremaFunctionSetRoot } from '../../../src/brep/surfaces/bspline/extrema/extrema-function-set-root.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { captureExtremaSystem } from '../helpers/extrema-system.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'

import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { capturePublicBsplineReplays } from './reference-pure-spline-replay-test-helpers.mjs'
import { generatedIds, meshingReaders } from './reference-meshing-trace-parity.helpers.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
/**
 * Collapses the last row of a bicubic patch into an apex, so its physical triangle
 * needs four sides in parameter space. Other rows bow along the free edge.
 * @param {number} height Curvature of the uncollapsed side in millimetres.
 * @param {boolean} rational Use a rational surface with unit weights.
 * @returns {Uint8Array} Generated open triangular patch.
 */
function collapsedPatch(height, rational) {
    const writer = new GeneratedStepFaces()
    const rows = [0, 1, 2, 3].map((i) =>
        [0, 1, 2, 3].map((j) => [i, ((j - 1.5) * (3 - i)) / 3, ((j === 0 || j === 3 ? 0 : height) * (3 - i)) / 3])
    )
    const grid = rows.map((row) => `(${row.map((point) => writer.point(point)).join(',')})`).join(',')
    const support = `3,3,(${grid}),.UNSPECIFIED.,.F.,.F.,.F.`
    const knots = '(4,4),(4,4),(0.,1.),(0.,1.),.UNSPECIFIED.'
    const weights = rows.map(() => '(1.,1.,1.,1.)').join(',')
    const surface = writer.add(
        rational
            ? `(BOUNDED_SURFACE()B_SPLINE_SURFACE(${support})B_SPLINE_SURFACE_WITH_KNOTS(${knots})GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${weights}))REPRESENTATION_ITEM('')SURFACE())`
            : `B_SPLINE_SURFACE_WITH_KNOTS('',${support},${knots})`
    )
    const rails = [rows.map((row) => row[0]), rows.map((row) => row[3]).reverse(), rows[0].toReversed()]
    writer.face(surface, [rails.map((rail) => writer.edge(writer.cubic(rail), rail[0], rail[3]))])
    return writer.bytes()
}

const { stock, diagnostic } = await meshingReaders()
for (const rational of [false, true]) {
    const bytes = collapsedPatch(0.7, rational)
    const [faceId] = generatedIds(bytes)
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const { faces, settings } = getRootFaces(linked, SemanticDocumentBuilder.build(linked))
    const face = faces[0]
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const label = rational ? 'rational' : 'polynomial'
    test(`a collapsed ${label} patch retains two UV nodes at the same physical apex`, async () => {
        const wire = BsplineSurfaceWire.sampleWireReplay(face.bounds[0], surface, settings, { faceSameSense: true, closePcurveGaps: true })
        const [start, end] = wire.meshBoundaryLoop.slice(1, 3)
        assert.deepEqual(
            [start.uv, end.uv],
            [
                [1, 0],
                [1, 1]
            ]
        )
        assert.ok(Math.hypot(...start.position.map((value, axis) => value - end.position[axis])) < 1e-12)
        for (const [linearUnit, scale] of [
            ['millimeter', 1],
            ['meter', 0.001]
        ]) {
            const params = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.03 * scale, angularDeflection: 0.55 }
            const { result, replays } = await capturePublicBsplineReplays(bytes, [faceId], params)
            const expected = stock.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            assert.deepEqual(result, expected)
            const reference = diagnostic.ReadStepFileWithTrace(bytes, params, {
                faceIds: [faceId],
                traceOnly: true,
                traceFullShape: true,
                recordOriginalMeshingPass: true
            })
            const computed = reference.trace.faces[0]
            const collapsed = computed.edgePolygons.find((edge) => edge.edgeId === 0)
            assert.equal(collapsed.nodes.length, 2)
            assert.deepEqual(
                collapsed.nodes.map((index) => computed.uvNodes[index]),
                [
                    [1, 0],
                    [1, 1]
                ]
            )
            assert.deepEqual(replays.get(faceId).compactedTriangulation.positions, computed.uvNodes)
            assert.deepEqual(replays.get(faceId).compactedTriangulation.indices, computed.triangles)
        }
    })
    test(`the ${label} patch resolves cached boundary endpoints and trimmed isoline extrema`, () => {
        const outer = face.bounds[0].edges.at(-1)
        const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(outer, surface, settings)
        assert.ok(samples.length > 2)
        assert.ok(Math.abs(samples[0].uv[0]) < Number.EPSILON)
        assert.equal(samples[0].uv[1], 1)
        assert.deepEqual(samples.at(-1).uv, [0, 0])
        // At V=1/2, the bicubic reduces to the straight segment from (0,0,0.525) to (3,0,0).
        // An external query first sees the extended isoline. The bounded solver must return to U=0.
        const external = [-0.05, 0, 0.525]
        const projection = BsplineIsoProjection.projectPointToIsoLine(surface, external, 1, 0.5, { precision: 1e-5 })
        const [u, v] = projection.uv
        assert.equal(v, 0.5)
        assert.ok(u < 0 && u > -1e-5)
        assert.ok(Math.abs(projection.distance - ((3 * u + 0.05) ** 2 + (0.525 * u) ** 2)) < 1e-14)
        const root = ExtremaFunctionSetRoot.solveExtremaFunctionSetRoot(
            [0.38, 0.29],
            [
                [0, 1],
                [0, 1]
            ],
            captureExtremaSystem(surface, external)
        )
        assert.equal(root[0], 0)
        assert.ok(Math.abs(root[1] - 0.5) < 2e-10)
        const interior = BsplineIsoProjection.projectPointToIsoLine(surface, [0.84, 0, 0.378], 1, 0.5, { precision: 1e-5 })
        assert.ok(Math.abs(interior.uv[0] - 0.28) < 1e-14)
        assert.ok(interior.distance < 1e-28)
    })
}
