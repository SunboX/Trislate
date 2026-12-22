import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { TorusEdgePolygons } from '../../../src/mesh/sampler/torus/trimmed-faces/edge-polygons.mjs'
import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { generatedIds, meshingReaders } from './reference-meshing-trace-parity.helpers.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'

/**
 * Measures whether two retained edge chains share the same pair of endpoints.
 *
 * @param {object} edge Topological edge.
 * @param {number[][]} points Reference edge polygon.
 * @returns {number} Endpoint mismatch in the better orientation.
 */
function endpointMismatch(edge, points) {
    return Math.min(
        CircularRailSampling.pointDistance(edge.start, points[0]) + CircularRailSampling.pointDistance(edge.end, points.at(-1)),
        CircularRailSampling.pointDistance(edge.end, points[0]) + CircularRailSampling.pointDistance(edge.start, points.at(-1))
    )
}

/**
 * Samples one shared trim edge with the sampler that its hosting surface family uses for meshing.
 *
 * @param {object} edge Topological edge.
 * @param {object} surface Hosting torus or B-spline surface.
 * @param {object} settings Meshing settings.
 * @returns {number[][]} Retained edge polygon.
 */
function sampleSharedEdgePoints(edge, surface, settings) {
    if (surface.type === 'torus') {
        return TorusEdgePolygons.resolveCornerEdgePoints(edge, surface, settings)
    }
    if (AnalyticGeometry.describeCurve(edge.curve).type === 'bspline_curve') {
        return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings).map((sample) => sample.position)
    }
    return RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
}

const { stock, diagnostic } = await meshingReaders()
for (const [family, bytes] of [
    ['perforated spline', buildMultiwireBsplineFixture()],
    ['curved conic rails', buildConicTrimmedBsplineFixture()],
    ['toroidal arcs', buildToroidalRectangleFixture()],
    ['capped periodic spline', buildPeriodicBsplineInnerWiresFixture()]
]) {
    test(`${family} preserves the original edge polygons and face ranges during serialization`, () => {
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const { faces, settings } = getRootFaces(linked, SemanticDocumentBuilder.build(linked))
        const sourceFaceIds = generatedIds(bytes)
        const outputFaceIds = sourceFaceIds.map((sourceId) => faces.findIndex((face) => face.id === sourceId) + 1)
        assert.ok(outputFaceIds.every((faceId) => faceId > 0))

        const expected = stock.ReadStepFile(bytes, null)
        assert.equal(expected.success, true)
        const result = diagnostic.ReadStepFileWithTrace(bytes, null, {
            traceOnly: true,
            traceFullShape: true,
            faceIds: sourceFaceIds,
            recordOriginalMeshingPass: true,
            recordOutputFaces: true,
            outputFaceIds,
            recordControlIterationTriangulations: false,
            recordControlIterationReplay: false,
            recordControlNodeDecisions: false,
            recordSurfaceNodeReplay: false,
            recordFrontierNodeReplay: false
        })
        assert.equal(result.success, true)
        assert.equal(result.trace.faces.length, sourceFaceIds.length)
        assert.equal(result.trace.outputFaces.length, outputFaceIds.length)

        // Preserve the ordinary full-shape pass and its shared edge budgets. The collector
        // observes only selected faces; no selected-face remesh or history replay is needed.
        for (const outputFaceId of outputFaceIds) {
            const face = faces[outputFaceId - 1]
            const computedFace = result.trace.faces.find((candidate) => candidate.faceId === face.id)
            const output = result.trace.outputFaces.find((candidate) => candidate.faceId === outputFaceId)
            assert.ok(computedFace, `Missing original original face ${face.id}`)
            assert.ok(output, `Missing original output face ${outputFaceId}`)
            assert.equal(output.sourceFaceId, face.id)
            const mesh = expected.meshes[0]
            const span = mesh.brep_faces[outputFaceId - 1]
            const indices = mesh.index.array.slice(span.first * 3, (span.last + 1) * 3)
            const offset = indices[0] - output.triangles[0]
            assert.deepEqual(
                indices,
                output.triangles.map((index) => index + offset),
                `Reference face ${face.id} dist triangles`
            )
            assert.deepEqual(
                output.points.flat(),
                mesh.attributes.position.array.slice(offset * 3, (offset + output.points.length) * 3),
                `Reference face ${face.id} dist positions`
            )
            assert.deepEqual(computedFace.points, output.points)
            for (const history of ['controlIterationTriangulations', 'controlNodeDecisions', 'surfaceNodeReplay', 'frontierNodeReplay']) {
                assert.equal(computedFace[history].length, 0, `Reference face ${face.id} must not retain ${history}`)
            }
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            for (const edge of face.bounds[0].edges) {
                const referenceEdge = computedFace.edgePolygons
                    .map((polygon) => ({ ...polygon, points: polygon.nodes.map((index) => computedFace.points[index]) }))
                    .filter((candidate) => candidate.points.length > 1)
                    .sort(
                        (first, second) =>
                            Number(second.edgeId === edge.id) - Number(first.edgeId === edge.id) ||
                            endpointMismatch(edge, first.points) - endpointMismatch(edge, second.points)
                    )[0]
                assert.ok(referenceEdge, `Missing original edge polygon for edge ${edge.id}`)
                assert.ok(endpointMismatch(edge, referenceEdge.points) < 1e-9)

                const currentPoints = sampleSharedEdgePoints(edge, surface, settings)
                const referencePoints =
                    CircularRailSampling.pointDistance(currentPoints[0], referenceEdge.points[0]) <=
                    CircularRailSampling.pointDistance(currentPoints[0], referenceEdge.points.at(-1))
                        ? referenceEdge.points
                        : referenceEdge.points.slice().reverse()
                assert.equal(currentPoints.length, referencePoints.length, `Edge ${edge.id} retained point count`)
                for (let index = 0; index < currentPoints.length; index += 1) {
                    assert.ok(
                        CircularRailSampling.pointDistance(currentPoints[index], referencePoints[index]) < 1e-11,
                        `Edge ${edge.id} sample ${index}`
                    )
                }
            }
        }
    })
}
