import { buildJoinedBand } from './generated-trim-geometry.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import { ReplayBoundaryTriangles } from '../../../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

/**
 * Canonicalizes oriented triangles without discarding multiplicity or winding.
 * @param {number[][]} triangles Vertex triples in winding order.
 * @returns {string[]} Sorted cyclic encodings with duplicates retained.
 */
function orientedTriangles(triangles) {
    return triangles
        .map(
            (triangle) =>
                [
                    triangle.join(','),
                    [triangle[1], triangle[2], triangle[0]].join(','),
                    [triangle[2], triangle[0], triangle[1]].join(',')
                ].sort()[0]
        )
        .sort()
}

/**
 * Orients constraints according to each polygon and the face's material side.
 * @param {object} face Original mesh trace including edge polygons and face orientation.
 * @returns {number[][]} Nondegenerate directed pairs in curve storage order.
 */
function frontierConstraints(face) {
    return face.edgePolygons
        .flatMap((edge) =>
            edge.nodes.slice(1).map((node, index) => {
                const pair = [edge.nodes[index], node]
                return edge.reversed === face.reversed ? pair : pair.reverse()
            })
        )
        .filter(([first, last]) => first !== last)
}

/**
 * Captures the original frontier and verifies diagnostic buffer packing against the release reader.
 * @returns {Promise<{output: object, bytes: Uint8Array}>} Mesh trace and generated STEP bytes.
 */
async function captureReferenceOriginalPass() {
    const referencePath = REFERENCE_DIAGNOSTIC_MODULE
    const referenceBuild = await require(referencePath)({
        locateFile: (file) => path.join(path.dirname(referencePath), file),
        print: () => {},
        printErr: () => {}
    })
    const bytes = buildJoinedBand()
    const output = referenceBuild.ReadStepFileWithTrace(bytes, null, {
        faceIds: [22],
        recordOriginalMeshingPass: true,
        recordControlIterationTriangulations: false,
        recordControlIterationReplay: false,
        recordControlNodeDecisions: false,
        recordSurfaceNodeReplay: false,
        recordFrontierNodeReplay: true
    })
    assert.equal(output.success, true)
    const dist = await require(REFERENCE_MODULE)()
    const publicReference = dist.ReadStepFile(bytes, null)
    assert.equal(publicReference.success, true)
    assert.equal(output.meshes.length, publicReference.meshes.length)
    for (let index = 0; index < output.meshes.length; index += 1) {
        const actual = output.meshes[index]
        const expected = publicReference.meshes[index]
        // The diagnostic writer packs 32-bit floats. The release build keeps 64-bit values.
        // Compare the packing separately from the raw frontier UV/graph checks below.
        for (const attribute of ['position', 'normal']) {
            assert.deepEqual(
                Array.from(actual.attributes[attribute].array),
                Array.from(expected.attributes[attribute].array, Math.fround),
                `Diagnostic public ${attribute} buffer ${index}`
            )
        }
        assert.deepEqual(Array.from(actual.index.array), Array.from(expected.index.array), `Diagnostic public triangle buffer ${index}`)
    }
    return { output, bytes }
}

test('reference B-spline frontier replay preserves polygon links through cleanup', async () => {
    const { output, bytes } = await captureReferenceOriginalPass()
    const face = output.trace.faces.find((entry) => entry.faceId === 22)
    assert.ok(face)
    const frontierCount = face.frontierUvNodes.length - 3
    const positions = face.preFrontierAdjustUvNodes.slice(0, frontierCount)
    const constraints = frontierConstraints(face)
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const surface = AnalyticGeometry.describeSurface(document.entities.get(face.faceId).linkedArgs[2])
    // The grid follows the measured parametric lengths and the tolerance floor of this face.
    const cells = BsplineRangeScale.resolveCircleCellCounts(surface, ...face.rangeSplitterLength, frontierCount, {
        linearDeflection: 2 * face.maxShapeTolerance
    })
    const actual = ReplayBoundaryTriangles.buildBaseTriangulation(positions, positions, {
        boundaryInsertionOrder: 'sum',
        constraintEdges: constraints,
        constraintBoundaryEdges: constraints,
        circleCellCounts: cells
    })
    const expected = []
    for (let index = 0; index < face.frontierTriangles.length; index += 3) {
        expected.push(face.frontierTriangles.slice(index, index + 3))
    }
    // Equal inputs must preserve that graph, including its retained unused vertices.
    assert.ok(expected.length > 10)
    assert.ok(frontierCount > 10)
    assert.deepEqual(orientedTriangles(actual.triangles), orientedTriangles(expected))
})
