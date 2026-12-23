import assert from 'node:assert/strict'
import test from 'node:test'

import { ReadIgesFile } from '../../../src/iges/reader.mjs'
import { buildIgesFixture, buildIgesTetrahedron } from '../../helpers/iges.mjs'

/**
 * Checks the bounds and oriented volume independently of the face diagonals chosen during tessellation.
 * @param {import('../../../src/api/types.mjs').ImportResult} result One imported solid.
 * @param {number[]} min Expected lower corner in output units.
 * @param {number[]} max Expected upper corner in output units.
 * @param {number} volume Expected solid volume in cubic output units.
 * @param {number} [faces=6] Number of planar faces.
 * @param {number} [triangles=12] Number of triangles on the boundary.
 * @returns {import('../../../src/api/types.mjs').ImportMesh} Verified mesh for checking presentation properties.
 */
function checkSolid(result, min, max, volume, faces = 6, triangles = 12) {
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 1)
    const [mesh] = result.meshes
    const positions = mesh.attributes.position.array
    const normals = mesh.attributes.normal.array
    const indices = mesh.index.array
    assert.equal(normals.length, positions.length)
    assert.equal(mesh.brep_faces.length, faces)
    assert.equal(indices.length, 3 * triangles)
    for (let axis = 0; axis < 3; axis++) {
        const values = positions.filter((_, i) => i % 3 === axis)
        assert.ok(Math.abs(Math.min(...values) - min[axis]) < 1e-10)
        assert.ok(Math.abs(Math.max(...values) - max[axis]) < 1e-10)
    }
    let signedVolume = 0
    for (let i = 0; i < indices.length; i += 3) {
        const corners = indices.slice(i, i + 3)
        const [a, b, c] = corners.map((index) => positions.slice(3 * index, 3 * index + 3))
        const u = b.map((x, axis) => x - a[axis])
        const v = c.map((x, axis) => x - a[axis])
        const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        const length = Math.hypot(...cross)
        for (const index of corners) {
            for (let axis = 0; axis < 3; axis++) {
                assert.ok(Math.abs(cross[axis] / length - normals[3 * index + axis]) < 1e-6)
            }
        }
        // Every oriented triangle contributes one signed tetrahedron with the origin as its fourth vertex.
        signedVolume += (a[0] * cross[0] + a[1] * cross[1] + a[2] * cross[2]) / 6
    }
    assert.ok(Math.abs(signedVolume - volume) < 1e-10 * volume)
    return mesh
}

test('IGES solids preserve Hollerith names, linear RGB and face ranges across text and byte views', async () => {
    const name = 'Plate, A; revision 2'
    const bytes = buildIgesFixture({ name, color: [40, 30, 80] })
    const padded = new Uint8Array(bytes.length + 18).fill(255)
    padded.set(bytes, 9)
    const source = new TextDecoder().decode(bytes).replaceAll('\n', '\r\n')
    const expected = await ReadIgesFile(bytes)
    const mesh = checkSolid(expected, [1, -3, 2], [5, 3, 11], 216)
    assert.deepEqual(expected.root, { name: '', meshes: [], children: [{ name, meshes: [0], children: [] }] })
    assert.equal(mesh.name, name)
    const color = [0.13286831974983215, 0.07323895394802094, 0.6038273572921753]
    assert.deepEqual(mesh.color, color)
    assert.deepEqual(
        mesh.brep_faces,
        Array.from({ length: 6 }, (_, index) => ({ first: 2 * index, last: 2 * index + 1, color }))
    )
    for (const input of [source, bytes.buffer, new DataView(padded.buffer, 9, bytes.length), Buffer.from(padded.buffer, 9, bytes.length)]) {
        assert.deepEqual(await ReadIgesFile(input), expected)
    }
})

test('IGES custom delimiters preserve a multiline Hollerith name in a stream of adjacent 80-column records', async () => {
    const name = 'Part ^ Group ! ' + 'Module '.repeat(9) + 'End'
    const bytes = buildIgesFixture({ name, customDelimiters: true })
    const stream = new TextDecoder().decode(bytes).replaceAll('\n', '')
    const result = await ReadIgesFile(stream)
    const mesh = checkSolid(result, [1, -3, 2], [5, 3, 11], 216)
    assert.equal(mesh.name, name)
})

test('IGES manifold shells use their actual vertices and oriented loops for a sheared prism', async () => {
    const result = await ReadIgesFile(buildIgesFixture({ name: '', color: null, topOffset: [1, 3] }))
    const mesh = checkSolid(result, [1, -3, 2], [6, 6, 11], 216)
    assert.equal(mesh.name, 'SOLID')
    assert.equal(mesh.color, undefined)
    assert.ok(mesh.brep_faces.every((face) => face.color === null))
})

test('IGES line edges and reversed plane supports preserve triangular winding and standard directory colors', async () => {
    const result = await ReadIgesFile(buildIgesTetrahedron())
    const mesh = checkSolid(result, [0, 0, 0], [6, 3, 4], 12, 4, 4)
    assert.equal(mesh.color, undefined)
    assert.deepEqual(
        mesh.brep_faces,
        Array.from({ length: 4 }, (_, index) => ({ first: index, last: index, color: [0, 1, 0] }))
    )
})

test('IGES block and manifold solids convert inch coordinates to requested units', async () => {
    for (const block of [false, true]) {
        const bytes = buildIgesFixture({ block, origin: [-1, 2, 0], size: [3, 5, 1], unit: 'inch' })
        for (const [linearUnit, factor] of Object.entries({ millimeter: 25.4, centimeter: 2.54, inch: 1, foot: 1 / 12, meter: 0.0254 })) {
            const result = await ReadIgesFile(bytes, { linearUnit })
            checkSolid(result, [-factor, 2 * factor, 0], [2 * factor, 7 * factor, factor], 15 * factor ** 3)
        }
    }
})

test('IGES transformation matrices rotate and translate a block before output scaling', async () => {
    const transform = [0, -1, 0, 3, 1, 0, 0, -8, 0, 0, 1, 4]
    const bytes = buildIgesFixture({ block: true, transform })
    const result = await ReadIgesFile(bytes, { linearUnit: 'centimeter' })
    checkSolid(result, [0, -0.7, 0.6], [0.6, -0.3, 1.5], 0.216)
})

test('IGES rejects incorrect parameter ownership, string lengths and incomplete section records', async () => {
    const source = new TextDecoder().decode(buildIgesFixture())
    for (const damaged of [source.replace(' 1P', ' 3P'), source.replace('5HCrate', '2HCrate'), source.trimEnd().slice(0, -1)]) {
        assert.notEqual(damaged, source)
        assert.deepEqual(await ReadIgesFile(damaged), { success: false })
    }
})

test('IGES rejects missing shell references, damaged topology, invalid lengths and incomplete input', async () => {
    const source = new TextDecoder().decode(buildIgesFixture())
    for (const damaged of [
        source.replace(/^186,\d+,/m, '186,99,'),
        source.replace(/^502,8,/m, '502,9,'),
        source.replace(/^508,4,/m, '508,7,')
    ]) {
        assert.notEqual(damaged, source)
        assert.deepEqual(await ReadIgesFile(damaged), { success: false })
    }
    const flat = buildIgesFixture({ size: [0, 1, 1] })
    const negative = buildIgesFixture({ block: true, size: [2, -3, 4] })
    for (const invalid of ['', '150,4,6,9;', source.slice(0, 500), flat, negative]) {
        assert.deepEqual(await ReadIgesFile(invalid), { success: false })
    }
})
