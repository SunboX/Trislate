import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Retains both sides of the periodic seam for a complete joint node/normal bijection. */
function asMesh(face) {
    return {
        name: 'face',
        attributes: { position: { array: face.positions.flat() }, normal: { array: face.normals.flat() } },
        index: { array: face.indices },
        brep_faces: [{ first: 0, last: face.indices.length / 3 - 1 }]
    }
}

test('a singular conical predecessor preserves its shared circle replacements on a later cylinder', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const options of [{}, { scale: 1.7, rotated: true }, { radius: 1.8, height: 4.1, firstAngle: 0.71, secondAngle: 1.4 }]) {
        const bytes = buildSeparateCircularCylinderFixture({ ...options, apexPredecessor: true })
        for (const params of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.023, angularDeflection: 0.39 }]) {
            await context.test(JSON.stringify({ options, params }), async () => {
                const expected = reference.ReadStepFile(bytes, params)
                const actual = await ReadStepFile(bytes, params)
                assert.equal(expected.success, true)
                assert.equal(actual.success, true)
                const comparison = compareReferenceMesh(
                    asMesh(extractPublicFace(actual.meshes[0], 1)), asMesh(extractPublicFace(expected.meshes[0], 1))
                )
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
                assert.ok(comparison.attributes.normal.maximumDistance < 1e-7, JSON.stringify(comparison.attributes.normal))
            })
        }
    }
})
