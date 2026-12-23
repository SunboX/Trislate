import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'

import { buildPeriodicNotchedTorusFixture, buildPeriodicLatitudeBandFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { generatedIds, meshingReaders } from './reference-meshing-trace-parity.helpers.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'

/**
 * Normalizes sub-nanometre parameter roundoff while preserving all seam occurrences.
 * @param {number[][]} points Ordered UV coordinates.
 * @returns {number[][]} Coordinates rounded to nine decimal places.
 */
function rounded(points) {
    return points.map((point) => point.map((value) => Number(value.toFixed(9))))
}

/**
 * Compares local triangle sets independently of node renumbering. The public
 * payload is also compared directly, including vertex numbers and triangle winding.
 * @param {number[][]} uvs Local parameters.
 * @param {number[]} indices Flattened triangle list.
 * @returns {string[]} Sorted triangle keys.
 */
function triangleGraph(uvs, indices) {
    const triangles = []
    for (let index = 0; index < indices.length; index += 3) {
        triangles.push(
            indices
                .slice(index, index + 3)
                .map((node) => uvs[node].map((value) => value.toFixed(6)).join(','))
                .sort()
                .join('|')
        )
    }
    return triangles.sort()
}

/**
 * Applies recorded interior insertions to the diagnostic frontier in its own node numbering.
 * @param {object} computedFace Original pass for a contractible quadrilateral.
 * @returns {void}
 */
function checkDirectReplay(computedFace) {
    // A reference frontier stores nodes in topological edge allocation order, which is
    // different from the classifier wire order. Constraints must use that same pool;
    // combining JS wire indexes with reference triangle indexes creates unrelated edges.
    const boundaryUvs = computedFace.classifierWires.reduce((longest, wire) => (wire.length > longest.length ? wire : longest), [])
    // Registration makes a round trip through the scaled face basis.
    // The resulting UVs can differ by one rounding step from the classifier input.
    const boundaryNodes = boundaryUvs.map((uv) => {
        const node = computedFace.frontierUvNodes.findIndex(([u, v]) => Math.hypot(u - uv[0], v - uv[1]) < 1e-13)
        assert.ok(node >= 0, 'Each reference classifier vertex must belong to its recorded frontier')
        return node
    })
    const constraintEdges = boundaryNodes.map((node, index) => [node, boundaryNodes[(index + 1) % boundaryNodes.length]])
    const geometryScale = {
        rangeU: [computedFace.rangeSplitterRangeMin[0], computedFace.rangeSplitterRangeMax[0]],
        rangeV: [computedFace.rangeSplitterRangeMin[1], computedFace.rangeSplitterRangeMax[1]],
        deltaU: computedFace.rangeSplitterDelta[0],
        deltaV: computedFace.rangeSplitterDelta[1]
    }

    const directReplay = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(
        boundaryUvs,
        {
            positions: computedFace.frontierUvNodes,
            indices: computedFace.frontierTriangles
        },
        computedFace.surfaceNodeReplay.filter((entry) => entry.outcome === 'inserted').map((entry) => entry.uv),
        {
            constraintMode: 'replay',
            interiorInsertionOrder: 'source',
            geometryScale,
            constraintEdges,
            constraintBoundaryEdges: constraintEdges,
            collectReplayOutcomes: true
        }
    )
    // Replay operates in the positive UV domain; the reference final-face trace applies
    // the face orientation when serializing triangles into the public mesh.
    const currentIndices = directReplay.indices.slice()
    if (computedFace.reversed) {
        for (let index = 0; index < currentIndices.length; index += 3) {
            ;[currentIndices[index + 1], currentIndices[index + 2]] = [currentIndices[index + 2], currentIndices[index + 1]]
        }
    }

    assert.ok(directReplay.replayOutcomes.length > 0)
    assert.deepEqual(triangleGraph(directReplay.positions, currentIndices), triangleGraph(computedFace.uvNodes, computedFace.triangles))
}

const { stock, diagnostic } = await meshingReaders()
for (const [family, bytes, rectangular] of [
    ['four circular sides', buildToroidalRectangleFixture(), true],
    ['translated sector', buildToroidalRectangleFixture({ translation: [-7.3, 1.9, 5.7], permutation: [1, 2, 0] }), true],
    ['notched lower rail', buildPeriodicNotchedTorusFixture(), false],
    ['closed latitude pair', buildPeriodicLatitudeBandFixture(), false],
    ['rail shared with an earlier face', buildPeriodicNotchedTorusFixture({ earlierSharedFacePhase: 2.1 }), false]
]) {
    for (const [linearUnit, scale] of [
        ['millimeter', 1],
        ['meter', 0.001]
    ]) {
        test(`toroidal ${family} preserves classifier, frontier and interior replay in ${linearUnit} units`, async (t) => {
            const previousFace = process.env.DEBUG_TORUS_REPLAY_FACE_ID
            const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, '__torusReplayDebugResult')
            t.after(() => {
                if (previousFace === undefined) {
                    delete process.env.DEBUG_TORUS_REPLAY_FACE_ID
                } else {
                    process.env.DEBUG_TORUS_REPLAY_FACE_ID = previousFace
                }
                if (previousDescriptor) {
                    Object.defineProperty(globalThis, '__torusReplayDebugResult', previousDescriptor)
                } else {
                    delete globalThis.__torusReplayDebugResult
                }
            })
            process.env.DEBUG_TORUS_REPLAY_FACE_ID = '*'
            delete globalThis.__torusReplayDebugResult
            const params = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.025 * scale, angularDeflection: 0.6 }
            const result = await ReadStepFile(bytes, params)
            const expected = stock.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            assert.deepEqual(result, expected)
            const source = globalThis.__torusReplayDebugResult
            assert.ok(source)
            const reference = diagnostic.ReadStepFileWithTrace(bytes, params, {
                faceIds: [source.faceId],
                edgeIds: generatedIds(bytes, 'EDGE_CURVE'),
                traceOnly: true,
                traceFullShape: true,
                recordOriginalMeshingPass: true,
                recordFrontierNodeReplay: true,
                recordSurfaceNodeReplay: true,
                recordControlNodeDecisions: false
            })
            assert.equal(reference.success, true)
            const face = reference.trace.faces.find((entry) => entry.faceId === source.faceId)
            const wire = source.wire
            assert.deepEqual(rounded(wire.classifierLoop.map(({ uv }) => uv)), rounded(face.classifierWires.at(-1)))
            assert.deepEqual(
                rounded(wire.frontierLoop.map(({ uv }) => uv)),
                rounded(face.frontierUvNodes.slice(0, wire.frontierLoop.length))
            )
            assert.deepEqual(
                triangleGraph(source.frontier.positions, source.frontier.indices),
                triangleGraph(face.frontierUvNodes, face.frontierTriangles)
            )
            assert.ok(source.seedUvs.length > 0)
            assert.deepEqual(rounded(source.seedUvs), rounded(face.acceptedSurfaceNodes))
            assert.deepEqual(
                source.triangulation.replayOutcomes.map(({ outcome }) => outcome),
                face.surfaceNodeReplay.map(({ outcome }) => outcome)
            )
            assert.deepEqual(
                rounded(source.triangulation.replayOutcomes.map(({ uv }) => uv)),
                rounded(face.surfaceNodeReplay.map(({ uv }) => uv))
            )
            assert.deepEqual(
                triangleGraph(source.triangulation.positions, source.triangulation.indices),
                triangleGraph(face.uvNodes, face.triangles)
            )
            if (rectangular) {
                assert.equal(wire.edgeSourceIndexes.length, 4)
                for (const [slot, sourceIndex] of wire.edgeSourceIndexes.entries()) {
                    const edge = source.face.bounds[0].edges[sourceIndex]
                    const polygon = face.edgePolygons.find((candidate) => candidate.edgeId === edge.id)
                    assert.deepEqual(wire.edgeParameters[slot], polygon.parameters)
                }
                checkDirectReplay(face)
            }
        })
    }
}
