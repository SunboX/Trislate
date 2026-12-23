import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createStyledFace } from '../helpers/styled-face-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })


for (const side of ['BOTH', 'POSITIVE', 'NEGATIVE']) {
    for (const enclosingStyle of [false, true]) {
        test(`direct ${side} face colors retain reference labels with enclosing style ${enclosingStyle}`, async () => {
            const reference = await referencePromise
            const bytes = createStyledFace(side, enclosingStyle)
            const actual = await ReadStepFile(bytes, null)
            const expected = reference.ReadStepFile(bytes, null)
            assert.ok(expected.meshes[0].brep_faces[0].color)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true })
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
        })
    }
}

for (const enclosingStyle of [false, true]) {
    test(`shared face styles survive both assembly placements with enclosing style ${enclosingStyle}`, async () => {
        const bytes = buildRepeatedStepInstanceFixture(createStyledFace('BOTH', enclosingStyle), [
            { origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
            { origin: [2, -3, 4], zAxis: [1, 0, 0], xAxis: [0, 1, 0] }
        ])
        const actual = await ReadStepFile(bytes, null)
        const expected = (await referencePromise).ReadStepFile(bytes, null)
        const authoredFaceColor = [0.25, 0.5, 0.75].map((channel) => Math.fround(((channel + 0.055) / 1.055) ** 2.4))
        assert.deepStrictEqual(
            expected.meshes.map((mesh) => mesh.brep_faces.map((face) => face.color)),
            [[authoredFaceColor], [authoredFaceColor]]
        )
        const comparison = compareReferenceResults(actual, expected, { strictRender: true })
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
    })
}
