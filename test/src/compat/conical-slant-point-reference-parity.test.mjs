import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { resolveMeshBoundaryLoop } from '../helpers/mesh-boundary-edges.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'

const comparisonBuild = await createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Checks the interior lattice in the local cone frame, independently of the order of its triangles.
 * The V coordinate runs along a generator of the cone, so its axial projection is V cos(angle).
 * @param {{positions: number[][], indices: number[]}} face Triangulated conical face.
 * @param {{angle: number, radius: number, height: number}} cone Half-angle in radians and dimensions in millimetres.
 * @param {{permutation: number[], translation: number[]}} placement Rigid placement in source units.
 * @param {number} scale Millimetres per output unit.
 * @returns {void}
 */
function assertSlantPoints(face, cone, placement, scale) {
    const boundary = new Set(resolveMeshBoundaryLoop(face))
    assert.ok(boundary.size > 0 && boundary.size < face.positions.length, 'Expected a cut seam and an interior lattice')
    const axes = [0, 1, 2].map((axis) => placement.permutation.indexOf(axis))
    for (const [index, point] of face.positions.entries()) {
        if (boundary.has(index)) {
            continue
        }
        const [x, y, z] = axes.map((axis) => point[axis] * scale - placement.translation[axis])
        assert.ok(z > 0 && z < cone.height)
        const slantDistance = z / Math.cos(cone.angle)
        const expectedRadius = cone.radius + slantDistance * Math.sin(cone.angle)
        assert.ok(Math.abs(Math.hypot(x, y) - expectedRadius) < 1e-10, 'Interior point left the cone')
    }
}

for (const cone of [
    { radius: 2.2, height: 8.7, angle: 0.31, phase: 0.37, upperPhase: 1.04 },
    { radius: 4.7, height: 5.3, angle: 0.71, phase: 2.14, upperPhase: 0.27, upperFirst: true, faceSameSense: false }
]) {
    const source = new TextDecoder().decode(buildConicalLatitudeFixture({ ...cone, origin: [0, 0, 0] }))
    for (const placement of [
        { permutation: [0, 1, 2], translation: [0, 0, 0] },
        { permutation: [1, 2, 0], translation: [3.7, -2.1, 0.9] }
    ]) {
        const bytes = buildStepFaceSubsetFixture(source, 12, placement, { lengthPrecision: 1e-6 })
        for (const parameters of [
            null,
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
            { linearUnit: 'inch' }
        ]) {
            test(`Conical slant coordinates and complete mesh ${JSON.stringify({ cone, placement, parameters })}`, async () => {
                const actual = await ReadStepFile(bytes, parameters)
                const expected = comparisonBuild.ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
                assert.deepStrictEqual(actual, expected)
                assert.equal(actual.meshes.length, 1)
                assert.equal(actual.meshes[0].brep_faces.length, 1)
                assertSlantPoints(extractPublicFace(actual.meshes[0], 0), cone, placement, parameters?.linearUnit === 'inch' ? 25.4 : 1)
            })
        }
    }
}
