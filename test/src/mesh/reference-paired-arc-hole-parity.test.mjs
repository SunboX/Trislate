import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPairedArcHoleFixture } from '../helpers/paired-arc-hole-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
for (const variation of [
    { clearance: 1e-6 },
    { clearance: 0.01 },
    { rotated: true, phase: 0.71 },
    { outer: 8, inner: 3, phase: 1.1 },
    { outer: 12, inner: 1.4, phase: 2.2, rotated: true },
    { outer: 3.5, inner: 2.6, clearance: 0.13, phase: -0.8 }
]) {
    test(`paired circular hole retains reference frontier triangles ${JSON.stringify(variation)}`, async () => {
        const bytes = buildPairedArcHoleFixture(variation)
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.1, angularDeflection: 0.5 }
        const source = await ReadStepFile(bytes, parameters)
        const reference = (await referencePromise).ReadStepFile(bytes, parameters)
        const comparison = compareReferenceResults(source, reference, { strictRender: true, exactAttributes: true })
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
    })
}
