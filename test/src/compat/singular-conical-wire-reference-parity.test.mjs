import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'

const comparisonBuild = await createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * The two ends of the collapsed apex edge have the same location and different incident normals.
 * Both indices must survive in a common triangle, even though its area is zero.
 * @param {{positions: number[][], normals: number[][], indices: number[]}} face Triangulated cone.
 * @param {number[]} apex Apex in placed millimetre coordinates.
 * @param {number} scale Millimetres per output unit.
 * @returns {void}
 */
function assertCollapsedEdge(face, apex, scale) {
    const endpoints = []
    for (const [index, point] of face.positions.entries()) {
        if (point.every((value, axis) => Math.abs(value * scale - apex[axis]) < 1e-10)) {
            endpoints.push(index)
        }
    }
    assert.equal(endpoints.length, 2, 'The apex needs one node for each side of the seam')
    const [first, second] = endpoints
    assert.notDeepStrictEqual(face.normals[first], face.normals[second])
    for (let offset = 0; offset < face.indices.length; offset += 3) {
        const triangle = face.indices.slice(offset, offset + 3)
        if (triangle.includes(first) && triangle.includes(second)) {
            return
        }
    }
    assert.fail('No triangle retains the collapsed edge at the apex')
}

for (const geometry of [
    { radius: 2.2, height: 8.7, firstAngle: 1.2, secondAngle: -0.8, vertexLoop: true },
    { radius: 3.6, height: 6, firstAngle: 0.4, secondAngle: 1.02, vertexLoop: false }
]) {
    const { vertexLoop, ...dimensions } = geometry
    let source = new TextDecoder().decode(buildSeparateCircularCylinderFixture({ ...dimensions, apexPredecessor: true }))
    if (!vertexLoop) {
        // With only the shared circular rim, the importer must infer the singular boundary.
        const rimOnly = source.replace("ADVANCED_FACE('',(#71,#72),#90,.F.)", "ADVANCED_FACE('',(#72),#90,.F.)")
        assert.notEqual(rimOnly, source)
        source = rimOnly
    }
    for (const placement of [
        { permutation: [0, 1, 2], translation: [0, 0, 0] },
        { permutation: [1, 2, 0], translation: [3.7, -2.1, 0.9] }
    ]) {
        const bytes = buildStepFaceSubsetFixture(source, [70, 12], placement, { lengthPrecision: 1e-6 })
        // The helper places the cone below the cylinder, with an axial extent of 40% of its height.
        const localApex = [1.3, -2.7, 4.1 - geometry.height * 0.4]
        const apex = placement.permutation.map((axis, index) => localApex[axis] + placement.translation[index])
        for (const parameters of [
            null,
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
            { linearUnit: 'inch' }
        ]) {
            test(`Singular cone and shared cylinder rim ${JSON.stringify({ geometry, placement, parameters })}`, async () => {
                const actual = await ReadStepFile(bytes, parameters)
                const expected = comparisonBuild.ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
                assert.deepStrictEqual(actual, expected)
                assert.equal(actual.meshes.length, 1)
                const [mesh] = actual.meshes
                assert.equal(mesh.brep_faces.length, 2)
                const cone = extractPublicFace(mesh, 0)
                assertCollapsedEdge(cone, apex, parameters?.linearUnit === 'inch' ? 25.4 : 1)
                const cylinder = new Set(extractPublicFace(mesh, 1).positions.map((point) => point.join(',')))
                const shared = new Set(cone.positions.map((point) => point.join(',')).filter((point) => cylinder.has(point)))
                assert.ok(shared.size > 2, 'The rim must share samples beyond its seam endpoints')
            })
        }
    }
}
