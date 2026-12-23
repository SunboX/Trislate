import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import { ReadFile } from '../../../src/api/read-file.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { ReadIgesFile } from '../../../src/iges/reader.mjs'
import { ReadBrepFile } from '../../../src/brep/exchange/reader.mjs'
import { buildBoxFixture } from '../../helpers/box.mjs'
import { buildBoxAssembly } from '../../helpers/box-assembly.mjs'
import { buildIgesFixture, buildIgesTetrahedron } from '../../helpers/iges.mjs'
import { buildBrepFixture } from '../../helpers/brep.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Computes the axis-aligned size of one emitted mesh.
 *
 * @param {object} mesh Public mesh payload.
 * @returns {number[]} XYZ extents.
 */
function getMeshSize(mesh) {
    const values = mesh.attributes?.position?.array ?? []
    if (values.length === 0) {
        return [0, 0, 0]
    }

    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (let index = 0; index < values.length; index += 3) {
        min[0] = Math.min(min[0], values[index])
        min[1] = Math.min(min[1], values[index + 1])
        min[2] = Math.min(min[2], values[index + 2])
        max[0] = Math.max(max[0], values[index])
        max[1] = Math.max(max[1], values[index + 1])
        max[2] = Math.max(max[2], values[index + 2])
    }

    return [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
}

/**
 * Computes the axis-aligned center of one emitted mesh.
 *
 * @param {object} mesh Public mesh payload.
 * @returns {number[]} XYZ center.
 */
function getMeshCenter(mesh) {
    const values = mesh.attributes?.position?.array ?? []
    if (values.length === 0) {
        return [0, 0, 0]
    }

    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (let index = 0; index < values.length; index += 3) {
        min[0] = Math.min(min[0], values[index])
        min[1] = Math.min(min[1], values[index + 1])
        min[2] = Math.min(min[2], values[index + 2])
        max[0] = Math.max(max[0], values[index])
        max[1] = Math.max(max[1], values[index + 1])
        max[2] = Math.max(max[2], values[index + 2])
    }

    return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
}

test('imports AP203 and AP214 solids, multibody products and nested assemblies', async () => {
    const cases = [
        [buildBoxAssembly({ schema: 'AUTOMOTIVE_DESIGN', separate: true }), 18],
        [buildBoxAssembly({ schema: 'CONFIG_CONTROL_DESIGN', related: true }), 18],
        [buildBoxFixture({ schema: 'AUTOMOTIVE_DESIGN', unit: 'meter' }), 1],
        [buildBoxFixture({ schema: 'CONFIG_CONTROL_DESIGN', unit: 'inch' }), 1],
        [buildBoxFixture({ schema: 'AUTOMOTIVE_DESIGN', faceColors: { 4: [0, 1, 0] } }), 1]
    ]

    for (const [bytes, expectedMeshCount] of cases) {
        const result = await ReadStepFile(bytes, null)
        assert.equal(result.success, true)
        assert.equal(result.meshes.length, expectedMeshCount)
    }
})

test('dispatches STEP through ReadFile and rejects unsupported format names', async () => {
    const bytes = buildBoxFixture()
    const stepResult = await ReadFile('step', bytes, null)
    const otherResult = await ReadFile('other', bytes, null)
    assert.equal(stepResult.success, true)
    assert.deepEqual(stepResult, await ReadStepFile(bytes, null))
    assert.deepEqual(otherResult, { success: false })
})

test('repeated subassemblies preserve their root and own separate ranges of mesh indices', async () => {
    const result = await ReadStepFile(buildBoxAssembly({ separate: true }), null)
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 18)
    assert.deepEqual(result.root, {
        name: '',
        meshes: [],
        children: [
            {
                name: 'Rack',
                meshes: [],
                children: [
                    { name: 'Base', meshes: [0], children: [] },
                    { name: 'Row', meshes: [1, 2, 3, 4, 5, 6, 7], children: [] },
                    { name: 'Row', meshes: [8, 9, 10, 11, 12, 13, 14], children: [] },
                    { name: 'Retainer', meshes: [15, 16, 17], children: [] }
                ]
            }
        ]
    })
})

test('assembly geometry uses millimetres by default for inch source dimensions', async () => {
    const result = await ReadStepFile(buildBoxAssembly({ separate: true }), null)
    assert.equal(result.success, true)
    const base = result.root.children[0].children.find((node) => node.name === 'Base')
    const size = getMeshSize(result.meshes[base.meshes[0]])
    for (const [axis, inches] of [13, 9, 0.75].entries()) {
        assert.ok(Math.abs(size[axis] - inches * 25.4) < 1e-6)
    }
})

test('assembly occurrence translations and local body centers scale together', async () => {
    const result = await ReadStepFile(buildBoxAssembly({ separate: true }), null)
    assert.equal(result.success, true)
    const retainer = result.root.children[0].children.find((node) => node.name === 'Retainer')
    const center = getMeshCenter(result.meshes[retainer.meshes[0]])
    for (const [axis, inches] of [-5 + 1, 3 + 0.5, 2 + 0.25].entries()) {
        assert.ok(Math.abs(center[axis] - inches * 25.4) < 1e-6)
    }
})

test('repeated subassemblies retain each component color in traversal order', async () => {
    const result = await ReadStepFile(buildBoxAssembly({ separate: true }), null)
    assert.equal(result.success, true)
    const cyan = [0, 1, 1]
    const red = [1, 0, 0]
    const blue = [0, 0, 1]
    const yellow = [1, 1, 0]
    const row = [blue, red, yellow, cyan, blue, red, yellow]
    assert.deepEqual(
        result.meshes.map((mesh) => mesh.color),
        [cyan, ...row, ...row, red, yellow, cyan]
    )
})

let referenceReader
for (const [name, options, meshCount] of [
    [
        'colored seven-part assembly',
        {
            unit: 'millimeter',
            groups: Array.from({ length: 7 }, (_, i) => ({ name: `Member ${i + 1}`, count: 1, positions: [[3 * i, -1, 0.5]] }))
        },
        7
    ],
    ['nested assembly with repeated subassemblies', { nested: true, separate: true }, 18]
]) {
    test(`AP214 ${name} matches complete reference mesh data`, async () => {
        referenceReader ??= createRequire(import.meta.url)(REFERENCE_MODULE)()
        const bytes = buildBoxAssembly({ ...options, schema: 'AUTOMOTIVE_DESIGN' })
        const expected = (await referenceReader).ReadStepFile(bytes, null)
        assert.equal(expected.success, true)
        assert.equal(expected.meshes.length, meshCount)
        assert.ok(expected.meshes.every((mesh) => mesh.color?.length === 3))
        assert.deepEqual(await ReadStepFile(bytes, null), expected)
    })
}

test('supports IGES import parity for solids', async () => {
    referenceReader ??= createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const [bytes, indexCount] of [
        [buildIgesFixture({ name: 'Bracket', color: [40, 30, 80] }), 36],
        [buildIgesFixture({ unit: 'inch', topOffset: [1, 3] }), 36],
        [buildIgesTetrahedron(), 12]
    ]) {
        const expected = (await referenceReader).ReadIgesFile(bytes, null)
        assert.equal(expected.success, true)
        assert.equal(expected.meshes.length, 1)
        assert.equal(expected.meshes[0].index.array.length, indexCount)
        assert.deepEqual(await ReadIgesFile(bytes), expected)
    }
})

test('supports BREP import parity for assemblies', async () => {
    referenceReader ??= createRequire(import.meta.url)(REFERENCE_MODULE)()
    const bytes = buildBrepFixture({
        placements: [
            [-2, 0, 9, 1],
            [9, 1, -1, 2],
            [0, 2, 1, -1]
        ],
        offset: [2, -3, 1]
    })
    const expected = (await referenceReader).ReadBrepFile(bytes, null)
    assert.equal(expected.success, true)
    assert.equal(expected.meshes.length, 3)
    assert.deepEqual(await ReadBrepFile(bytes), expected)
})

test('dispatches IGES and BREP formats through ReadFile', async () => {
    const iges = buildIgesFixture()
    const brep = buildBrepFixture()
    const parameters = { linearUnit: 'centimeter' }
    const options = { includeSurfaceNormals: true }
    for (const [formats, reader, bytes, wrong] of [
        [['IGES', 'igs'], ReadIgesFile, iges, brep],
        [['BrEp'], ReadBrepFile, brep, iges]
    ]) {
        const expected = await reader(bytes, parameters, options)
        assert.equal(expected.success, true)
        assert.ok(expected.meshes.every((mesh) => mesh.attributes.surfaceNormal?.array.length === mesh.attributes.position.array.length))
        for (const format of formats) {
            assert.deepEqual(await ReadFile(format, bytes, parameters, options), expected)
            assert.deepEqual(await ReadFile(format, wrong), { success: false })
        }
    }
})
