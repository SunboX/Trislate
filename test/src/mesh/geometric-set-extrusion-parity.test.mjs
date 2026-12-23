import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { createRequire } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'

import { encodePhysicalExtrusionBounds } from '../helpers/physical-extrusion-bounds.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

const reference = require(REFERENCE_MODULE)()

for (const inches of [false, true]) {
    for (const basis of ['circle', 'ellipse', 'bspline', 'rational-bspline']) {
        for (const linearUnit of ['millimeter', 'inch']) {
            test(`finite geometric set preserves the sweep depth ${JSON.stringify({ inches, basis, linearUnit })}`, async () => {
                const bytes = buildFiniteExtrusionFixture(inches, basis)
                const outputScale = (inches ? 25.4 : 1) / (linearUnit === 'inch' ? 25.4 : 1)
                const options = {
                    linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.02 * outputScale, angularDeflection: 0.5
                }
                const imported = await ReadStepFile(bytes, options)
                const expected = (await reference).ReadStepFile(encodePhysicalExtrusionBounds(bytes, options), options)
                assert.equal(expected.success, true)
                assert.deepStrictEqual(imported, expected)
                const [mesh] = imported.meshes
                assert.ok(mesh.index.array.length > 0)
                const x = basis.endsWith('bspline') ? 0 : outputScale
                const vertices = new Set(mesh.index.array)
                for (const depth of [0, 0.6 * outputScale]) {
                    const corner = [x, 0, depth]
                    assert.ok([...vertices].some((index) =>
                        corner.every((value, i) => Math.abs(mesh.attributes.position.array[index * 3 + i] - value) < 1e-10)
                    ))
                }
            })
        }
    }
}
