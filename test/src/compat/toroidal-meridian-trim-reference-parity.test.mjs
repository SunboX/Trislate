import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds an oriented synthetic face while retaining the same underlying torus geometry. */
function buildOrientedMeridianFixture(options) {
    const { faceReversed, boundReversed, ...geometry } = options
    let source = new TextDecoder().decode(buildSplitMeridianTorusFixture(geometry))
    if (faceReversed) source = source.replace(/(#12=ADVANCED_FACE\([^\n]*,)\.T\.\);/, '$1.F.);')
    if (boundReversed) source = source.replace("#14=FACE_BOUND('',#16,.T.);", "#14=FACE_BOUND('',#16,.F.);")
    return new TextEncoder().encode(source)
}

for (const options of [
    { scale: 0.5, rotated: true, reversed: false, splitWireFirst: true },
    { scale: 0.3, rotated: false, reversed: true, splitWireFirst: true, secondMeridianClosed: true },
    { scale: 0.3, rotated: false, reversed: false, splitWireFirst: true, faceReversed: true },
    { scale: 0.5, rotated: true, reversed: false, splitWireFirst: true, boundReversed: true }
]) {
    for (const linearUnit of ['millimeter', 'inch']) {
        test(`periodic torus trim retains reference wire ordering and numeric arrays: ${JSON.stringify({...options, linearUnit })}`, async () => {
            const bytes = buildOrientedMeridianFixture(options)
            const reference = await referencePromise
            const expected = reference.ReadStepFile(bytes, { linearUnit })
            const actual = await ReadStepFile(bytes, { linearUnit })
            assert.equal(expected.success, true)
            assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
            assert.deepEqual(actual, expected)
        })
    }
}
