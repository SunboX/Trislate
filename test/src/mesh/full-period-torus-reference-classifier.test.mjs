import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const factory = require(REFERENCE_MODULE)

const referencePromise = factory({ locateFile: (name) => path.join(REFERENCE_DIR, name) })
const band = new TextDecoder().decode(buildPeriodicNotchedTorusFixture({ seam: 0.73, lower: -0.65, upper: 0.83 }))
const bandFace = Number(band.match(/#(\d+)=ADVANCED_FACE/)[1])

for (const { parameters, placement } of [
    { parameters: { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.5 } },
    { parameters: { linearDeflectionType: 'absolute_value', linearDeflection: 0.012, angularDeflection: 0.35 } },
    { parameters: { linearDeflectionType: 'absolute_value', linearDeflection: 0.01079392387975753, angularDeflection: 0.5 } },
    { parameters: { linearDeflectionType: 'absolute_value', linearDeflection: 0.08, angularDeflection: 0.7 } },
    {
        parameters: { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.5 },
        placement: { permutation: [2, 0, 1] }
    },
    {
        parameters: { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.5 },
        placement: { permutation: [1, 2, 0], translation: [2, -4, 1] }
    }
]) {
    test(`full-period torus trim retains the reference graph ${JSON.stringify({ parameters, placement })}`, async () => {
        const bytes = buildStepFaceSubsetFixture(band, bandFace, placement)
        const reference = await referencePromise
        const expected = reference.ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(actual.success, true)
        assert.equal(expected.success, true)
        assert.equal(actual.meshes.length, expected.meshes.length)
        const report = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
        assert.equal(report.equal, true, JSON.stringify(report))
    })
}

for (const parameters of [
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.5 },
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.012, angularDeflection: 0.35 }
]) {
    for (const options of [
        {},
        { seam: 0 },
        { seam: Math.PI },
        { seam: 4 },
        { seam: 5.6 },
        { seam: 3.5, lower: -0.6, upper: 0.8, notch: 0.25, start: 1.8, end: 2.9 },
        { lower: -0.2, upper: 0.65, notch: 0.3, start: 1.8, end: 2.9 },
        { seam: 1.1, lower: -0.6, upper: 0.6, notch: 0.1, start: 2.1, end: 2.5 }
    ]) {
        test(`periodic analytic trims retain the complete reference graph ${JSON.stringify({ options, parameters })}`, async () => {
            const bytes = buildPeriodicNotchedTorusFixture(options)
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assert.equal(actual.meshes.length, expected.meshes.length)
            const report = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
            assert.equal(report.equal, true, JSON.stringify(report))
        })
    }
}

for (const placement of [{ permutation: [2, 0, 1] }, { permutation: [1, 2, 0], translation: [2, -4, 1] }]) {
    test(`companion-selected torus seam retains the reference graph after ${JSON.stringify(placement)}`, async () => {
        const source = new TextDecoder().decode(buildPeriodicNotchedTorusFixture({ seam: 4 }))
        const bytes = buildStepFaceSubsetFixture(source, 55, placement)
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.012, angularDeflection: 0.35 }
        const expected = (await referencePromise).ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(actual.success, true)
        assert.equal(expected.success, true)
        assert.equal(actual.meshes.length, expected.meshes.length)
        const report = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
        assert.equal(report.equal, true, JSON.stringify(report))
    })
}

for (const options of [
    { seam: 0.73, laterSharedFacePhase: 1.4 },
    { seam: 0.73, earlierSharedFacePhase: 1.4 },
    { seam: 0.73, laterSharedFacePhase: 1.4, reverseUpperCurve: true },
    { seam: 0.73, earlierSharedFacePhase: 1.4, reverseUpperCurve: true },
    { seam: 0.3, laterSharedFacePhase: 2.15 },
    { seam: 4, laterSharedFacePhase: 1.4 }
]) {
    for (const parameters of [
        { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.25 },
        { linearUnit: 'foot' }
    ]) {
        test(`shared torus latitude retains reference replacement occurrences and seam endpoints ${JSON.stringify({ options, parameters })}`, async () => {
            const bytes = buildPeriodicNotchedTorusFixture({ lowerSeam: Math.PI, lower: -0.6, upper: Math.PI, ...options })
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.ok(isDeepStrictEqual(actual, expected), 'the full public result must retain every ordered reference mesh scalar')
        })
    }
}
