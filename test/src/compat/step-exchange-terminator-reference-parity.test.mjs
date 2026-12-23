import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

test('STEP exchange termination ignores application trailers like the reference lexer', async () => {
    const reference = await referencePromise
    for (const radius of [0.7, 3.1]) {
        const source = new TextDecoder().decode(buildClosedSphericalCircleFixture({ radius }))
        const expected = reference.ReadStepFile(new TextEncoder().encode(source), null)
        assert.equal(expected.success, true)
        for (const trailer of ['\n{ external data }', '\n// external data', '\n/* unterminated', "\n'unterminated"]) {
            const bytes = new TextEncoder().encode(source + trailer)
            const referenceWithTrailer = reference.ReadStepFile(bytes, null)
            assert.deepEqual(referenceWithTrailer, expected)
            const actual = await ReadStepFile(bytes, null)
            assert.equal(compareReferenceResults(actual, expected, { strictRender: true }).equal, true)
        }
    }
})
