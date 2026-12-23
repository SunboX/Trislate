import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildArcBsplineFixture, buildPlanarArcFixture, buildPlanarSplineFixture } from '../helpers/reference-trim-variants-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

// The NURBS range splitter depends on the supporting surface; neither edge
// composition nor an adjacent sphere prescribes a fixed mesh or arc spacing.
test('varied analytic and spline trim loops match reference mesh output', async () => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const fixtures = [
        ...[1, 3, 5].map((count) => buildArcBsplineFixture({ count, reversed: count === 5 })),
        ...[3, 5, 8].map((lineCount) => buildPlanarArcFixture({ lineCount, reverseCircle: lineCount === 5, reverseWire: lineCount === 8 })),
        ...[3, 5, 8].flatMap((lineCount) =>
            [false, true].map((oneArc) => buildPlanarSplineFixture({ lineCount, oneArc, reversed: oneArc }))
        ),
        ...[0, 1.7].map((height) => buildMultiwireBsplineFixture({ height, holes: [], rotate: height !== 0 }))
    ]
    for (const [index, bytes] of fixtures.entries()) {
        for (const params of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.04, angularDeflection: 0.6 }]) {
            const expected = reference.ReadStepFile(bytes, params)
            assert.ok(
                expected.meshes.some((mesh) => mesh.index.array.length > 0),
                `reference fixture ${index} must be nonempty`
            )
            assert.deepStrictEqual(await ReadStepFile(bytes, params), expected, `reference fixture ${index}`)
        }
    }
})
