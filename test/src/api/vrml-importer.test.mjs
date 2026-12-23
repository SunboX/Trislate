import test from 'node:test'
import assert from 'node:assert/strict'

import { createVrmlFixture } from '../../helpers/vrml-fixture.mjs'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { ReadVrmlFile } from '../../../src/api/vrml-importer.mjs'

test('VRML importer converts a VRML 2 IndexedFaceSet shape into a baseline mesh result', () => {
    const source = `#VRML V2.0 utf8
Shape {
  appearance Appearance {
    material DEF RED Material {
      diffuseColor 0.8 0.1 0.2
    }
  }
  geometry IndexedFaceSet {
    coord Coordinate {
      point [0 0 0, 1 0 0, 1 1 0, 0 1 0]
    }
    coordIndex [0, 1, 2, 3, -1]
  }
}`

    const result = ReadVrmlFile(source, { fileName: 'sample.wrl', linearUnit: 'meter' })

    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 1)
    assert.deepEqual(result.meshes[0].color, [0.6038273572921753, 0.010022825561463833, 0.03310476616024971])
    assert.deepEqual(result.meshes[0].index.array, [0, 1, 2, 0, 2, 3])
    assert.deepEqual(result.root.children[0].meshes, [0])
})

test('VRML importer converts a VRML 1 Separator with direct mesh nodes', () => {
    const source = `#VRML V1.0 ascii
Separator {
  Material {
    diffuseColor [0.2 0.3 0.4]
  }
  Coordinate3 {
    point [0 0 0, 0 1 0, 1 1 0]
  }
  IndexedFaceSet {
    coordIndex [0, 1, 2, -1]
  }
}`

    const result = ReadVrmlFile(source, { fileName: 'baseline.wrl', linearUnit: 'meter' })

    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 1)
    assert.deepEqual(result.meshes[0].color, [0.03310476616024971, 0.07323895394802094, 0.13286831974983215])
    assert.deepEqual(result.meshes[0].attributes.position.array, [0, 0, 0, 0, 1, 0, 1, 1, 0])
    assert.deepEqual(result.meshes[0].index.array, [0, 1, 2])
})

// Public format dispatch and malformed-input coverage belong at the API boundary.

test('public ReadFile dispatches case-insensitive WRL/VRML aliases and preserves STEP aliases', async () => {
    for (const format of ['vrml', 'wrl', 'VRML', 'WrL']) {
        const result = await ReadFile(format, createVrmlFixture())
        assert.equal(result.success, true, format)
        assert.deepEqual(result.meshes[0].attributes.position.array, [0, 0, 0, 1000, 0, 0, 1000, 1000, 0, 0, 1000, 0])
    }
    for (const format of ['step', 'stp', 'STP']) {
        assert.deepEqual(await ReadFile(format, ''), { success: false })
    }
    assert.deepEqual(await ReadFile('unknown', createVrmlFixture()), { success: false })
    assert.deepEqual(await ReadFile({}, createVrmlFixture()), { success: false })
})

test('VRML reader accepts bytes and offset views and converts meters to output units', () => {
    const source = createVrmlFixture({ translation: [2, -3, 4] })
    const bytes = new TextEncoder().encode(source)
    const padded = new Uint8Array(bytes.length + 8)
    padded.set(bytes, 4)
    for (const input of [source, bytes, bytes.buffer, new DataView(padded.buffer, 4, bytes.length), Buffer.from(bytes)]) {
        for (const [linearUnit, factor] of Object.entries({ millimeter: 1000, centimeter: 100, meter: 1, inch: 1000 / 25.4, foot: 1000 / 304.8 })) {
            const result = ReadVrmlFile(input, { linearUnit })
            assert.equal(result.success, true)
            assert.deepEqual(result.meshes[0].attributes.position.array.slice(0, 3), [2 * factor, -3 * factor, 4 * factor])
        }
    }
})

test('VRML reader keeps winding and re-evaluates DEF/USE meshes in instance transforms', () => {
    const source = `#VRML V2.0 utf8
DEF PANEL Shape {
  geometry IndexedFaceSet {
    coord Coordinate { point [0 0 0, 1 0 0, 0 1 0] }
    coordIndex [0, 1, 2, -1]
  }
}
Transform { translation 2 0 0 children [ USE PANEL ] }
`
    const result = ReadVrmlFile(source, { linearUnit: 'meter' })
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 2)
    assert.deepEqual(result.meshes[1].attributes.position.array, [2, 0, 0, 3, 0, 0, 2, 1, 0])
    const reversed = ReadVrmlFile(createVrmlFixture({ ccw: false }))
    assert.deepEqual(reversed.meshes[0].index.array, [3, 2, 1, 3, 1, 0])
})

test('inline rotation fields leave the following child list and instance transforms intact', () => {
    const source = `#VRML V2.0 utf8
DEF TRIANGLE Shape {
    geometry IndexedFaceSet {
        coord Coordinate { point [0 0 0, 1 0 0, 0 1 0] }
        coordIndex [0 1 2 -1]
    }
}
Transform {
    rotation 0 0 1 1.5707963267948966
    children [ USE TRIANGLE ]
}
Transform {
    translation 3 2 0
    rotation 0 0 1 0
    scale 2 3 1
    children [ USE TRIANGLE ]
}`
    const result = ReadVrmlFile(source, { linearUnit: 'meter' })
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 3)
    const rotated = result.meshes[1].attributes.position.array
    const expected = [0, 0, 0, 0, 1, 0, -1, 0, 0]
    assert.equal(rotated.length, expected.length)
    for (const [index, value] of expected.entries()) {
        assert.ok(Math.abs(rotated[index] - value) < 1e-12)
    }
    assert.deepEqual(result.meshes[2].attributes.position.array, [3, 2, 0, 5, 2, 0, 3, 5, 0])
})

test('VRML reader rejects malformed and non-finite geometry without throwing', () => {
    const valid = createVrmlFixture()
    const invalid = [
        null, {}, '', 'ISO-10303-21;',
        valid.replace('#VRML V2.0 utf8', '#VRML V3.0 utf8'),
        valid.replace('0, 1, 2, 3, -1', '0, 1, 90, -1'),
        valid.replace('0, 1, 2, 3, -1', '0, 1, 1.5, -1'),
        valid.replace('0, 1, 2, 3, -1', '0, 1, -2, -1'),
        valid.replace('1 0 0', '1e999 0 0'),
        valid.slice(0, -3),
        '#VRML V2.0 utf8\nUSE MISSING'
    ]
    for (const input of invalid) {
        assert.equal(ReadVrmlFile(input).success, false)
    }
    assert.equal(ReadVrmlFile(valid, { linearUnit: 'unsupported' }).success, false)
    assert.equal(ReadVrmlFile('#VRML V2.0 utf8\nGroup { children [] }').success, false)
})
