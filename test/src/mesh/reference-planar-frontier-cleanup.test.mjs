import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { buildSlottedPlate, buildPerforatedPlate, buildSegmentedRing } from '../helpers/planar-plate-fixtures.mjs'
import { buildPlanarArcFixture, buildPlanarSplineFixture } from '../helpers/reference-trim-variants-fixture.mjs'
import { generatedIds, meshingReaders } from './reference-meshing-trace-parity.helpers.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'

const { stock, diagnostic } = await meshingReaders()
/**
 * Compares connectivity independently of element allocation and cyclic triangle order.
 * @param {number[]} indices Flattened triangle list in physical node numbering.
 * @returns {string[]} Sorted undirected triangle keys.
 */
function triangleKeys(indices) {
    return Array.from({ length: indices.length / 3 }, (_, index) =>
        indices
            .slice(index * 3, index * 3 + 3)
            .sort((a, b) => a - b)
            .join(',')
    ).sort()
}

for (const [family, bytes] of [
    ['deep slot', buildSlottedPlate(4.5)],
    ['shallow reversed slot', buildSlottedPlate(0.13, { reverseLineCurves: true, faceSameSense: false })],
    ['cubic return', buildPlanarSplineFixture({ lineCount: 4 })]
]) {
    test(`planar frontier cleanup preserves the incoming and final graph for a ${family}`, () => {
        const result = diagnostic.ReadStepFileWithTrace(bytes, null, { faceIds: generatedIds(bytes), traceOnly: true })
        assert.equal(result.success, true)
        assert.equal(result.trace.faces.length, 1)
        for (const face of result.trace.faces) {
            const boundary = face.uvNodes.slice()
            const classifier = face.classifierWires.at(-1)
            const chain = classifier.map((uv) => boundary.findIndex((point) => Math.hypot(point[0] - uv[0], point[1] - uv[1]) < 1e-13))
            assert.ok(chain.every((index) => index >= 0))
            assert.equal(new Set(chain).size, boundary.length)
            // The classifier records the exact inputs before the round trip through
            // the scaled grid. Use those parameters with physical node numbering.
            for (const [offset, index] of chain.entries()) {
                boundary[index] = classifier[offset]
            }
            const directions = chain.map((index, offset) => [index, chain[(offset + 1) % chain.length]])
            // Edge polygons allocate links in each curve's stored parameter order. Classifier
            // orientation controls the link direction, independently of that allocation order.
            const links = face.edgePolygons.flatMap((edge) =>
                edge.nodes
                    .slice(1)
                    .map((node, index) =>
                        directions.find(([a, b]) => (a === node && b === edge.nodes[index]) || (b === node && a === edge.nodes[index]))
                    )
            )
            const actual = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(
                boundary,
                [],
                {
                    rangeU: [face.rangeSplitterRangeMin[0], face.rangeSplitterRangeMax[0]],
                    rangeV: [face.rangeSplitterRangeMin[1], face.rangeSplitterRangeMax[1]],
                    deltaU: face.rangeSplitterDelta[0],
                    deltaV: face.rangeSplitterDelta[1]
                },
                'bowyer_watson',
                'replay',
                {
                    constraintEdges: links,
                    constraintBoundaryEdges: links,
                    applyReplayFrontierAdjust: true,
                    preserveReplayTriangleOrder: true,
                    debugBoundaryReplay: true
                }
            )
            assert.deepEqual(
                triangleKeys(actual.boundaryReplay.at(-1).indices),
                triangleKeys(face.preFrontierAdjustTriangles),
                `Face ${face.faceId} must enter frontier adjustment with the exact frontier graph`
            )
            assert.deepEqual(triangleKeys(actual.indices), triangleKeys(face.triangles), `Face ${face.faceId} final frontier graph`)
        }
    })
}

for (const [family, bytes, holes] of [
    ['a semicircle with a split return', buildPlanarArcFixture({ lineCount: 5, radius: 1.75 }), 0],
    ['independently phased arc segments', buildSegmentedRing(11, 0.65), 1],
    ['four complete circles', buildPerforatedPlate(2), 4],
    ['sixteen subdivided circular holes', buildPerforatedPlate(4, true), 16],
    ['thirty-six cylindrical openings', buildPerforatedPlate(6), 36]
]) {
    test(`planar graph with ${family} preserves every interior boundary and triangle`, async () => {
        for (const params of [
            null,
            { linearUnit: 'meter', linearDeflectionType: 'absolute_value', linearDeflection: 0.000035, angularDeflection: 0.85 }
        ]) {
            const expected = stock.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            const actual = await ReadStepFile(bytes, params)
            assert.deepEqual(actual, expected)
            const mesh = actual.meshes[0]
            // All nodes lie on the constraint rings. Euler's formula for this connected
            // planar component gives T = V - 2 + 2h, independently of arc subdivision.
            const vertices = new Set(mesh.index.array)
            assert.equal(mesh.index.array.length / 3, vertices.size - 2 + 2 * holes)
            const counts = new Map()
            for (let i = 0; i < mesh.index.array.length; i += 3) {
                for (let j = 0; j < 3; j++) {
                    const pair = [mesh.index.array[i + j], mesh.index.array[i + ((j + 1) % 3)]]
                    const key = pair.sort((a, b) => a - b).join(',')
                    counts.set(key, (counts.get(key) ?? 0) + 1)
                }
            }
            assert.ok([...counts.values()].every((count) => count === 1 || count === 2))
            assert.equal([...counts.values()].filter((count) => count === 1).length, vertices.size)
        }
    })
}
