import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildBoxFixture } from '../../helpers/box.mjs'
import { buildBoxAssembly } from '../../helpers/box-assembly.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()
const schema = 'CONFIG_CONTROL_DESIGN'
for (const [description, bytes, label] of [
    [
        'display name takes priority over an identifier',
        buildBoxFixture({ schema, product: 'Side plate', identifier: 'A-42' }),
        'Side plate'
    ],
    ['missing display name falls back to identifier', buildBoxFixture({ schema, product: '', identifier: 'Body-27' }), 'Body-27'],
    ['escaped apostrophe survives parsing', buildBoxFixture({ schema, product: "Guide's seat" }), "Guide's seat"],
    ['empty labels remain empty', buildBoxFixture({ schema, product: '', identifier: '' }), ''],
    ['occurrences retain component names', buildBoxAssembly({ schema, related: true, separate: true, name: 'Column set' }), 'Column set'],
    [
        'nested products retain part and parent labels',
        buildBoxAssembly({ schema, nested: true, separate: true, name: 'Module set' }),
        'Module set'
    ]
]) {
    test(`AP203 product naming matches the reference when ${description}`, async () => {
        const result = await ReadStepFile(bytes, null)
        const baseline = (await referencePromise).ReadStepFile(bytes, null)
        assert.equal(result.success, true)
        assert.equal(baseline.success, true)
        assert.equal(result.root.children[0].name, label)
        assert.deepStrictEqual(result.root, baseline.root)
        assert.deepStrictEqual(
            result.meshes.map((mesh) => mesh.name),
            baseline.meshes.map((mesh) => mesh.name)
        )
    })
}
