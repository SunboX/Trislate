import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

const placements = [
    { permutation: [0, 1, 2], translation: [0, 0, 0] },
    { permutation: [1, 2, 0], translation: [3.7, -2.1, 0.9] }
]

for (const geometry of [
    { secondMeridianAngle: 2.6, secondMeridianClosed: true },
    { secondMeridianAngle: 1.9, splitWireFirst: true, capFirstMeridian: true }
]) {
    const boundary = geometry.secondMeridianClosed ? 'closed' : 'split'
    test(`reversed ${boundary} torus meridian retains the negative-U material side and complete mesh`, async () => {
        const source = new TextDecoder().decode(buildSplitMeridianTorusFixture({ ...geometry, reversed: true }))
        const faceIds = [...source.matchAll(/#(\d+)=ADVANCED_FACE/g)].map((match) => Number(match[1]))
        const reference = await referencePromise
        for (const placement of placements) {
            const bytes = buildStepFaceSubsetFixture(source, faceIds, placement, { lengthPrecision: 1e-6 })
            for (const parameters of [
                null,
                { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
                { linearUnit: 'inch' }
            ]) {
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reference.ReadStepFile(bytes, parameters)
                assert.ok(actual.success && expected.success)
                assert.equal(actual.meshes.length, 1)
                assert.equal(actual.meshes[0].brep_faces.length, geometry.capFirstMeridian ? 2 : 1)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify({ placement, parameters, comparison }))

                // Increasing V at U = 0 leaves material on the clockwise side. Recover the local
                // azimuth from each used vertex to rule out filling the complementary wedge.
                const { permutation, translation } = placement
                const unit = parameters?.linearUnit === 'inch' ? 25.4 : 1
                const azimuths = extractPublicFace(actual.meshes[0], 0).positions.map((point) => {
                    const local = permutation.map((_, axis) => {
                        const index = permutation.indexOf(axis)
                        return point[index] * unit - translation[index]
                    })
                    // The generated torus is centered at (3, -2, 4) mm before placement.
                    return Math.atan2(local[1] + 2, local[0] - 3)
                })
                assert.ok(azimuths.some((angle) => angle < -Math.PI / 2))
                assert.ok(azimuths.some((angle) => Math.abs(angle - geometry.secondMeridianAngle) < 1e-9))
                assert.ok(azimuths.every((angle) => angle <= 1e-9 || angle >= geometry.secondMeridianAngle - 1e-9))
            }
        }
    })
}
