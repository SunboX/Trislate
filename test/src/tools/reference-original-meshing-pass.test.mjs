import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const diagnosticPath = path.resolve(REFERENCE_DIAGNOSTIC_MODULE)

/**
 * Canonicalizes cyclic triangle order without reversing orientation.
 * @param {number[]} indices Vertex indexes in triangle order.
 * @returns {string[]} Sorted triangle keys with multiplicity preserved.
 */
function orientedGraph(indices) {
    return Array.from({ length: indices.length / 3 }, (unused, index) => {
        const [a, b, c] = indices.slice(index * 3, index * 3 + 3)
        return [`${a},${b},${c}`, `${b},${c},${a}`, `${c},${a},${b}`].sort()[0]
    }).sort()
}

test(
    'original reference meshing-pass tracing preserves the dist graph before targeted replay',
    {
        skip: !existsSync(diagnosticPath),
        timeout: 600000
    },
    async () => {
        const bytes = new Uint8Array(await fs.readFile(new URL('../../testfiles/step-scenes/sleeve-array.step', import.meta.url)))
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.8, angularDeflection: 0.39 }
        const reference = await require(REFERENCE_MODULE)({ locateFile: (file) => path.join(REFERENCE_DIR, file) })
        const diagnostic = await require(diagnosticPath)({
            locateFile: (file) => path.join(path.dirname(diagnosticPath), file),
            print: () => {},
            printErr: () => {}
        })
        const expectedMeshes = reference.ReadStepFile(bytes, params).meshes
        assert.equal(expectedMeshes.length, 3)
        const expectedMesh = expectedMeshes[2]
        // The third sleeve sits at the part origin. Its four annular shoulders are
        // separated by cylindrical walls and share their STEP IDs across occurrences.
        const shell = new TextDecoder().decode(bytes).match(/OPEN_SHELL\('',\(([^)]+)\)/)[1]
        const sourceIds = shell.split(',').map((id) => Number(id.slice(1)))
        assert.equal(sourceIds.length, 8)
        assert.equal(expectedMesh.brep_faces.length, sourceIds.length)
        const offset = expectedMeshes[0].brep_faces.length + expectedMeshes[1].brep_faces.length
        const selections = [0, 2, 4, 6].map((faceIndex) => ({
            faceIndex,
            outputId: offset + faceIndex + 1,
            sourceId: sourceIds[faceIndex]
        }))
        const result = diagnostic.ReadStepFileWithTrace(bytes, params, {
            recordOriginalMeshingPass: true,
            recordOutputFaces: true,
            traceOnly: true,
            faceIds: selections.map((selection) => selection.sourceId),
            outputFaceIds: selections.map((selection) => selection.outputId),
            recordControlIterationTriangulations: false,
            recordControlIterationReplay: false,
            recordControlNodeDecisions: false,
            recordSurfaceNodeReplay: false,
            recordFrontierNodeReplay: false
        })
        assert.equal(result.success, true)
        assert.equal(result.trace.outputFaces.length, selections.length)
        assert.equal(result.trace.faces.length, selections.length)
        for (const { faceIndex, outputId, sourceId } of selections) {
            const expected = extractPublicFace(expectedMesh, faceIndex)
            // The diagnostic writer exports single-precision coordinates. Keep this
            // packing check separate from the unrounded reference trace/dist geometry below.
            assertReferenceRenderedFace(extractPublicFace(result.meshes[2], faceIndex), {
                ...expected,
                positions: expected.positions.map((point) => Array.from(point, Math.fround)),
                normals: expected.normals.map((normal) => Array.from(normal, Math.fround))
            })
            const output = result.trace.outputFaces.find((face) => face.faceId === outputId)
            assert.equal(output.sourceFaceId, sourceId)
            assert.equal(output.points.length, expected.positions.length)
            const remap = output.points.map((point) =>
                expected.positions.findIndex((candidate) => Math.hypot(...point.map((value, axis) => value - candidate[axis])) < 1e-9)
            )
            assert.ok(remap.every((index) => index >= 0))
            assert.equal(new Set(remap).size, expected.positions.length)
            assert.deepEqual(orientedGraph(output.triangles.map((index) => remap[index])), orientedGraph(expected.indices))
            const face = result.trace.faces.find((candidate) => candidate.faceId === sourceId)
            assert.deepEqual(face.uvNodes, output.uvNodes)
            assert.deepEqual(orientedGraph(face.triangles), orientedGraph(output.triangles))
        }
    }
)
