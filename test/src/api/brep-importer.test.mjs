import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadBrepFile } from '../../../src/brep/exchange/reader.mjs'
import { buildBrepFixture } from '../../helpers/brep.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Checks the bounds and oriented surface of a rectangular occurrence in world coordinates.
 * @param {import('../../../src/api/types.mjs').ImportMesh} mesh One solid from the public result.
 * @param {number[]} low Expected minimum XYZ coordinates.
 * @param {number[]} high Expected maximum XYZ coordinates.
 * @returns {void}
 */
function assertBox(mesh, low, high) {
    const points = mesh.attributes.position.array
    const normals = mesh.attributes.normal.array
    const indices = mesh.index.array
    assert.equal(indices.length, 36)
    assert.equal(normals.length, points.length)
    assert.deepEqual(
        mesh.brep_faces,
        Array.from({ length: 6 }, (_, index) => ({ first: 2 * index, last: 2 * index + 1, color: null }))
    )
    for (let axis = 0; axis < 3; axis++) {
        const values = points.filter((_, i) => i % 3 === axis)
        assert.equal(Math.min(...values), low[axis])
        assert.equal(Math.max(...values), high[axis])
    }

    // Both triangle winding and vertex normals must point out of the solid after placement.
    const center = low.map((value, i) => (value + high[i]) / 2)
    for (let i = 0; i < indices.length; i += 3) {
        const vertices = indices.slice(i, i + 3)
        const [a, b, c] = vertices.map((index) => points.slice(3 * index, 3 * index + 3))
        const u = b.map((value, k) => value - a[k])
        const v = c.map((value, k) => value - a[k])
        const cross = u.map((_, k) => u[(k + 1) % 3] * v[(k + 2) % 3] - u[(k + 2) % 3] * v[(k + 1) % 3])
        assert.ok(cross.reduce((dot, value, k) => dot + value * (a[k] - center[k]), 0) > 0)
        const length = Math.hypot(...cross)
        for (const index of vertices) {
            assert.ok(cross.every((value, k) => value / length === normals[3 * index + k]))
        }
    }
}

test('BREP applies local offsets before parent rotations and retains each repeated occurrence', async () => {
    const bytes = buildBrepFixture({
        size: [2, 7, 5],
        placements: [
            [-2, 0, 9, 1],
            [9, 1, -1, 2],
            [0, 2, 1, -1]
        ],
        offset: [2, -3, 1]
    })
    const result = await ReadBrepFile(bytes)
    assert.equal(result.success, true)
    assert.deepEqual(result.root, { name: '', meshes: [0, 1, 2], children: [] })
    assert.equal(result.meshes.length, 3)
    assertBox(result.meshes[0], [-6, 2, 10], [1, 4, 15])
    assertBox(result.meshes[1], [5, -3, 0], [7, 4, 5])
    assertBox(result.meshes[2], [-3, -2, 2], [4, 0, 7])
})

test('BREP preserves circular rims, seam normals and cap connectivity across repeated placements', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    const cases = [
        // An explicit identity matrix still transforms normals. The unplaced use keeps the stored directions.
        { cylinder: { radius: 2, height: 7 }, placements: [null, [0, 0, 0], [8, 0, 0]] },
        {
            cylinder: { radius: 2, height: 7 },
            placements: [
                [1, -2, 3],
                [8, -9, 4]
            ]
        },
        {
            cylinder: { radius: 3.75, height: 1.5 },
            placements: [
                [1, -2, 3, 1],
                [8, -9, 4, 2]
            ]
        },
        {
            cylinder: { radius: 1.125, height: 7.25 },
            placements: [
                [3, 4, 5],
                [2, 8, 4],
                [12, -3, 8]
            ]
        }
    ]
    for (const options of cases) {
        const bytes = buildBrepFixture(options)
        for (const params of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.1, angularDeflection: 0.3 }]) {
            const expected = reference.ReadBrepFile(bytes, params)
            assert.equal(expected.success, true)
            assert.equal(expected.meshes.length, options.placements.length)
            assert.ok(expected.meshes.every((mesh) => mesh.brep_faces.length === 3))
            const result = await ReadBrepFile(bytes, params)
            assert.deepEqual(result, expected)
            assert.notEqual(result.meshes[0].index.array, result.meshes[1].index.array)
        }
    }
})

test('BREP retains the serialized angular limits even when the rim endpoints coincide', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    const model = buildBrepFixture({
        cylinder: { radius: 2, height: 7 },
        placements: [
            [1, -2, 3],
            [8, -9, 4]
        ]
    })
    const turn = 2 * Math.PI
    const rounded = new TextEncoder().encode(new TextDecoder().decode(model).replaceAll(String(turn), turn.toPrecision(15)))
    const expected = reference.ReadBrepFile(rounded, null)
    assert.equal(expected.success, true)
    assert.notDeepEqual(
        expected.meshes[0].attributes.position.array,
        reference.ReadBrepFile(model, null).meshes[0].attributes.position.array
    )
    assert.deepEqual(await ReadBrepFile(rounded), expected)
})

test('BREP composes location powers in file order and inverts rigid placements', async () => {
    const placements = [
        [2, -5, 1, 1],
        [9, 0, 3]
    ]
    const product = await ReadBrepFile(
        buildBrepFixture({
            placements,
            rootTransform: [
                [1, 1],
                [2, 1]
            ]
        })
    )
    assert.equal(product.success, true)
    assertBox(product.meshes[0], [14, -6, 5], [16, -3, 9])
    assertBox(product.meshes[1], [8, 4, 7], [11, 6, 11])

    const inverse = await ReadBrepFile(buildBrepFixture({ placements, rootTransform: [[1, -1]] }))
    assert.equal(inverse.success, true)
    assertBox(inverse.meshes[0], [0, 0, 0], [2, 3, 4])
    assertBox(inverse.meshes[1], [5, -9, 2], [8, -7, 6])
})

test('BREP accepts text, full buffers and byte ranges while preserving unitless coordinates', async () => {
    const bytes = buildBrepFixture({ size: [0.25, 4, 1.5], placements: [[3, 1, -8]], nested: false })
    const text = new TextDecoder().decode(bytes)
    const padded = new Uint8Array(bytes.length + 24).fill(255)
    padded.set(bytes, 9)
    for (const input of [text, text.replaceAll('\n', '\r\n'), bytes.buffer, new DataView(padded.buffer, 9, bytes.length)]) {
        const result = await ReadBrepFile(input, { linearUnit: 'meter' })
        assert.equal(result.success, true)
        assert.equal(result.meshes.length, 1)
        assertBox(result.meshes[0], [3, 1, -8], [3.25, 5, -6.5])
    }
})

test('BREP rejects invalid geometry, corrupt counts, missing references and cyclic shape graphs', async () => {
    const text = new TextDecoder().decode(buildBrepFixture())
    const invalid = [
        null,
        {},
        '',
        'ISO-10303-21;',
        text.slice(0, text.indexOf('Sh\n')),
        text.replace('Locations 2', 'Locations 999999999'),
        text.replace(/Sh\n\n0101100\n-\d+ 0 /, 'Sh\n\n0101100\n'),
        text.replace(/Wi\n\n0101100\n[+-]\d+ 0 /, 'Wi\n\n0101100\n'),
        text.replace('1 1 0 0 2\n0\n', '1 1 0 0 0\n0\n'),
        text.replace('Ve\n1e-7\n0 0 0', 'Ve\n1e-7\n0 0 1e999'),
        text.replace('1 1 0 0 2\n0\n', '1 999 0 0 2\n0\n'),
        text.replace('+2 1 +2 2 *', '+2 1 +2 999 *'),
        text.replace('+2 1 +2 2 *', '+1 1 +2 2 *'),
        text.replace(/\+1 0\n$/, '+999 0\n')
    ]
    for (const [index, input] of invalid.entries()) {
        assert.notEqual(input, text)
        assert.equal((await ReadBrepFile(input)).success, false, `Invalid input ${index}`)
    }
})
