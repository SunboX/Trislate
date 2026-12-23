import assert from 'node:assert/strict'
import test from 'node:test'

import { ReadVrmlFile } from '../../../src/api/vrml-importer.mjs'

test('VRML 1 nested Separators inherit and restore material and Coordinate3 state', () => {
    const source = `#VRML V1.0 ascii
Separator {
    Material { diffuseColor 1 0 0 }
    Coordinate3 { point [0 0 0, 2 0 0, 0 1 0] }
    Separator {
        IndexedFaceSet { coordIndex [0 1 2 -1] }
        Material { diffuseColor 0 1 0 }
        Coordinate3 { point [0 0 5, 2 0 5, 0 1 5] }
        IndexedFaceSet { coordIndex [0 1 2 -1] }
    }
    IndexedFaceSet { coordIndex [0 1 2 -1] }
}`
    const result = ReadVrmlFile(source, { linearUnit: 'meter' })
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 3)
    const [inherited, local, restored] = result.meshes
    assert.deepEqual(inherited.attributes.position.array, [0, 0, 0, 2, 0, 0, 0, 1, 0])
    assert.deepEqual(inherited.color, [1, 0, 0])
    assert.deepEqual(local.attributes.position.array, [0, 0, 5, 2, 0, 5, 0, 1, 5])
    assert.deepEqual(local.color, [0, 1, 0])
    assert.deepEqual(restored.attributes, inherited.attributes)
    assert.deepEqual(restored.color, inherited.color)
})

test('VRML 2 shared coordinates use the transform and material of each enclosing shape', () => {
    const source = `#VRML V2.0 utf8
Transform {
    translation 10 20 30
    center 1 1 0
    scale 2 3 1
    children [
        Transform {
            translation 1 -1 4
            children [
                Shape {
                    appearance Appearance { material Material { diffuseColor 1 0 0 } }
                    geometry IndexedFaceSet {
                        coord DEF CORNERS Coordinate { point [1 1 0, 3 1 0, 1 2 0] }
                        coordIndex [0 1 2 -1]
                    }
                }
            ]
        }
        Shape {
            appearance Appearance { material Material { diffuseColor 0 0 1 } }
            geometry IndexedFaceSet { coord USE CORNERS coordIndex [0 2 1 -1] }
        }
    ]
}`
    const result = ReadVrmlFile(source, { linearUnit: 'meter' })
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 2)
    const [child, sibling] = result.meshes
    // Scaling about (1, 1, 0) doubles the child's X offset and triples its Y offset.
    assert.deepEqual(child.attributes.position.array, [13, 18, 34, 17, 18, 34, 13, 21, 34])
    assert.deepEqual(sibling.attributes.position.array, [11, 21, 30, 15, 21, 30, 11, 24, 30])
    assert.deepEqual(child.color, [1, 0, 0])
    assert.deepEqual(sibling.color, [0, 0, 1])
    assert.deepEqual(child.index.array, [0, 1, 2])
    assert.deepEqual(sibling.index.array, [0, 2, 1])
})

test('VRML 2 preserves face winding independently of solid when the last delimiter is omitted', () => {
    const forward = [0, 1, 2, 0, 2, 3]
    const reverse = [2, 1, 0, 3, 2, 0]
    const variants = [
        ['', forward],
        ['solid FALSE', forward],
        ['solid TRUE ccw FALSE', reverse],
        ['ccw FALSE solid FALSE', reverse]
    ]
    for (const [flags, expected] of variants) {
        const source = `#VRML V2.0 utf8
Shape {
    geometry IndexedFaceSet {
        ${flags}
        coord Coordinate { point [0 0 0, 2 0 0, 2 1 0, 0 1 0] }
        coordIndex [0 1 2 -1 0 2 3]
    }
}`
        const result = ReadVrmlFile(source)
        assert.equal(result.success, true, flags)
        assert.deepEqual(result.meshes[0].index.array, expected, flags)
    }
})

test('VRML 2 rejects incomplete coordinates, missing indices and an invalid second face', () => {
    const coordinates = 'coord Coordinate { point [0 0 0, 1 0 0, 0 1 0] }'
    const invalid = [
        'coordIndex [0 1 2 -1]',
        'coord Coordinate { point [0 0 0, 1 0 0, 0 1] } coordIndex [0 1 2 -1]',
        coordinates,
        `${coordinates} coordIndex []`,
        `${coordinates} coordIndex [0 1 -1]`,
        `${coordinates} coordIndex [0 1 2 -1 0 2 3]`
    ]
    for (const fields of invalid) {
        const source = `#VRML V2.0 utf8\nShape { geometry IndexedFaceSet { ${fields} } }`
        assert.equal(ReadVrmlFile(source).success, false, fields)
    }
})

/**
 * Builds a row of adjacent unit quads with separate indices for face or vertex attributes.
 * @param {number} count Number of quads sharing vertical edges.
 * @param {boolean} perVertex Whether each corner has its own color and normal index.
 * @returns {string} A VRML 2 geometry field in local coordinates, in meters.
 */
function indexedStrip(count, perVertex) {
    const points = []
    const faces = []
    const attributes = []
    for (let x = 0; x <= count; x += 1) {
        points.push(`${x} 0 0`, `${x} 1 0`)
        if (x < count) {
            const start = 2 * x
            faces.push(`${start} ${start + 2} ${start + 3} ${start + 1} -1`)
            attributes.push(perVertex ? '0 1 1 0 -1' : String(x % 2))
        }
    }
    const flag = perVertex ? 'TRUE' : 'FALSE'
    const indices = attributes.join(', ')
    return `geometry IndexedFaceSet {
        colorPerVertex ${flag}
        color Color { color [1 0 0, 0 1 0] }
        colorIndex [${indices}]
        coord Coordinate { point [${points.join(', ')}] }
        normalPerVertex ${flag}
        normal Normal { vector [0 0 1, 0 0 -1] }
        normalIndex [${indices}]
        coordIndex [${faces.join(', ')}]
    }`
}

for (const perVertex of [false, true]) {
    for (const [quads, copies] of [
        [1, 3],
        [7, 9],
        [2048, 1]
    ]) {
        const scope = perVertex ? 'vertex' : 'face'
        test(`VRML 2 keeps material and coordinate indices across ${copies} strips of ${quads} quads with per-${scope} attributes`, () => {
            const geometry = indexedStrip(quads, perVertex)
            const shapes = Array.from({ length: copies }, (_, index) => {
                const name = index % 2 === 0 ? 'Blue' : 'Yellow'
                const rgb = index % 2 === 0 ? '0 0 1' : '1 1 0'
                const material =
                    index < 2
                        ? `DEF ${name} Material {
                        ambientIntensity 0.1 emissiveColor 0.4 0 0 specularColor 0.2 0.2 0.2
                        diffuseColor ${rgb} shininess 0.3 transparency 0.25
                    }`
                        : `USE ${name}`
                const appearance = `appearance Appearance { material ${material} }`
                const fields = index % 2 === 0 ? [geometry, appearance] : [appearance, geometry]
                return `Transform { translation 0 ${index * 2} 0 children [Shape { ${fields.join('\n')} }] }`
            })
            const source = `#VRML V2.0 utf8\nTransform { children [${shapes.join('\n')}] }`
            const bytes = new TextEncoder().encode(perVertex ? source : source.replaceAll('\n', '\r\n'))
            const result = ReadVrmlFile(bytes, { linearUnit: 'meter' })
            assert.equal(result.success, true)
            assert.equal(result.meshes.length, copies)
            for (const [index, mesh] of result.meshes.entries()) {
                // Independent color and normal streams must leave the material and triangulation unchanged.
                assert.deepEqual(mesh.color, index % 2 === 0 ? [0, 0, 1] : [1, 1, 0])
                assert.deepEqual(result.root.children[index].meshes, [index])
                assert.equal(mesh.attributes.position.array.length, 6 * (quads + 1))
                assert.equal(mesh.index.array.length, 6 * quads)
                for (let x = 0; x <= quads; x += 1) {
                    const y = index * 2
                    assert.deepEqual(mesh.attributes.position.array.slice(6 * x, 6 * x + 6), [x, y, 0, x, y + 1, 0])
                    if (x < quads) {
                        const first = 2 * x
                        assert.deepEqual(mesh.index.array.slice(6 * x, 6 * x + 6), [
                            first,
                            first + 2,
                            first + 3,
                            first,
                            first + 3,
                            first + 1
                        ])
                    }
                }
            }
        })
    }
}
