import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const height of [1e-12, 0.17]) {
    test(`shared triangulations retain reference local normals across placed instances at height ${height}`, async () => {
        const reference = await referencePromise
        for (const angle of [0, 0.37, 1.17]) {
            const placements = [[3.73, -1.17, 4.91], [17.31, -23.7, 11.9], [-4.17, 3.91, -0.73]].map((origin, index) => ({
                origin,
                zAxis: index === 2 ? [0, 1, 0] : [0, 0, 1],
                xAxis: [Math.cos(angle), index === 2 ? 0 : Math.sin(angle), index === 2 ? Math.sin(angle) : 0]
            }))
            const bytes = buildRepeatedStepInstanceFixture(buildMultiwireBsplineFixture({ height, holes: [] }), placements)
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                const parameters = { linearUnit }
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify({ height, angle, linearUnit, comparison }))
            }
        }
    })
}
