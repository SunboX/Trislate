import { ImportResultWriter } from '../../../src/serialize/result-writer.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import { buildBoxFixture } from '../../helpers/box.mjs'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'

test('a solid preserves the root wrapper and mesh metadata', async () => {
    const bytes = buildBoxFixture({ product: 'Block', color: [1, 0.6, 0] })
    const result = await ReadFile('step', bytes, null)

    assert.equal(result.success, true)
    assert.deepStrictEqual(result.root, {
        name: '',
        meshes: [],
        children: [
            {
                name: 'Block',
                meshes: [0],
                children: []
            }
        ]
    })
    assert.equal(result.meshes.length, 1)
    assert.deepStrictEqual(result.meshes[0].name, 'Block')
    assert.deepStrictEqual(result.meshes[0].color, [1, 0.31854677200317383, 0])
    assert.equal(result.meshes[0].attributes.position.array.length, 72)
    assert.equal(result.meshes[0].attributes.normal.array.length, 72)
    assert.equal(result.meshes[0].index.array.length, 36)
    assert.deepStrictEqual(result.meshes[0].brep_faces, [
        { first: 0, last: 1, color: null },
        { first: 2, last: 3, color: null },
        { first: 4, last: 5, color: null },
        { first: 6, last: 7, color: null },
        { first: 8, last: 9, color: null },
        { first: 10, last: 11, color: null }
    ])
})

test('a black finish preserves the product label on the mesh and root child', async () => {
    const result = await ReadFile('step', buildBoxFixture({ product: 'Square plate', size: [10, 10, 2], color: [0, 0, 0] }), null)

    assert.equal(result.success, true)
    assert.equal(result.root.children[0].name, 'Square plate')
    assert.equal(result.meshes.length, 1)
    assert.equal(result.meshes[0].name, 'Square plate')
    assert.deepStrictEqual(result.meshes[0].color, [0, 0, 0])
    assert.equal(result.meshes[0].attributes.position.array.length, 72)
    assert.equal(result.meshes[0].attributes.normal.array.length, 72)
    assert.equal(result.meshes[0].index.array.length, 36)
    assert.deepStrictEqual(result.meshes[0].brep_faces, [
        { first: 0, last: 1, color: null },
        { first: 2, last: 3, color: null },
        { first: 4, last: 5, color: null },
        { first: 6, last: 7, color: null },
        { first: 8, last: 9, color: null },
        { first: 10, last: 11, color: null }
    ])
})

test('face styles override a gray solid without replacing its name or base color', async () => {
    const bytes = buildBoxFixture({
        product: 'Housing',
        color: [0.8, 0.8, 0.8],
        faceColors: { 0: [1, 0, 0], 3: [0, 0, 1], 5: [0, 0.65, 0] }
    })
    const result = await ReadFile('step', bytes, null)

    assert.equal(result.success, true)
    assert.equal(result.root.children[0].name, 'Housing')
    assert.equal(result.meshes.length, 1)
    assert.equal(result.meshes[0].name, 'Housing')
    assert.deepStrictEqual(result.meshes[0].color, [0.6038273572921753, 0.6038273572921753, 0.6038273572921753])
    assert.deepStrictEqual(result.meshes[0].brep_faces, [
        { first: 0, last: 1, color: [1, 0, 0] },
        { first: 2, last: 3, color: null },
        { first: 4, last: 5, color: null },
        { first: 6, last: 7, color: [0, 0, 1] },
        { first: 8, last: 9, color: null },
        { first: 10, last: 11, color: [0, 0.38005632162094116, 0] }
    ])
})

test('writeResult preserves preorder hierarchy without inventing placeholder meshes', () => {
    const result = ImportResultWriter.write({
        roots: [
            {
                name: 'parent',
                kind: 'part',
                color: null,
                children: [
                    {
                        name: 'child',
                        kind: 'part',
                        color: null,
                        children: []
                    }
                ]
            }
        ]
    })

    assert.deepStrictEqual(result.root, {
        name: '',
        meshes: [],
        children: [
            {
                name: 'parent',
                meshes: [],
                children: [
                    {
                        name: 'child',
                        meshes: [],
                        children: []
                    }
                ]
            }
        ]
    })
    assert.deepStrictEqual(result.meshes, [])
})

test('ReadStepFile fails closed for malformed and empty buffers', async () => {
    await assert.doesNotReject(async () => {
        const cases = [new Uint8Array(), new ArrayBuffer(0), new DataView(new ArrayBuffer(0)), new TextEncoder().encode('not a step')]
        for (const buffer of cases) {
            const result = await ReadStepFile(buffer, null)
            assert.deepStrictEqual(result, { success: false })
        }
    })
})
