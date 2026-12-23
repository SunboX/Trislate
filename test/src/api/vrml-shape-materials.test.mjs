import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { ReadVrmlFile } from '../../../src/api/vrml-importer.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceBuild = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)()
const geometry = `IndexedFaceSet {
    coord Coordinate { point [0 0 0, 2 0 0, 0 1 0] }
    coordIndex [0, 1, 2, -1]
}`
const appearance = 'Appearance { material Material { diffuseColor 0.8 0.1 0.2 } }'

/**
 * Checks color assignment and geometry independently against the reference reader.
 *
 * @param {string} source Synthetic VRML source.
 * @returns {object} JavaScript import result.
 */
function compareReference(source) {
    const result = ReadVrmlFile(source)
    const reference = referenceBuild.ReadVrmlFile(Buffer.from(source), null)
    assert.equal(result.success, true)
    assert.equal(reference.success, true)
    assert.equal(result.meshes.length, reference.meshes.length)
    for (const [index, mesh] of result.meshes.entries()) {
        assert.deepEqual(mesh.color, reference.meshes[index].color)
        assert.deepEqual(mesh.attributes.position.array, Array.from(reference.meshes[index].attributes.position.array))
        assert.deepEqual(mesh.index.array, Array.from(reference.meshes[index].index.array))
    }
    return result
}

test('VRML Shape appearance applies identically before and after geometry', () => {
    const first = compareReference(`#VRML V2.0 utf8\nShape { appearance ${appearance} geometry ${geometry} }`)
    const last = compareReference(`#VRML V2.0 utf8\nShape { geometry ${geometry} appearance ${appearance} }`)
    assert.deepEqual(last, first)
})

test('deferred geometry honors reusable materials and appearance without leaking between shapes', () => {
    const result = compareReference(`#VRML V2.0 utf8
Shape { appearance Appearance { material DEF TINT Material { diffuseColor 0.1 0.6 0.9 } } }
Shape {
    geometry ${geometry}
    appearance DEF FINISH Appearance { material USE TINT }
}
Shape { geometry ${geometry} appearance ${appearance} }
Shape { geometry ${geometry} appearance USE FINISH }
`)
    assert.equal(result.meshes.length, 3)
    assert.deepEqual(result.meshes[0].color, result.meshes[2].color)
    assert.notDeepEqual(result.meshes[0].color, result.meshes[1].color)
})

test('geometry-first Shape instances retain their own transforms and material bindings', () => {
    const source = `#VRML V2.0 utf8
DEF PANEL Shape { geometry ${geometry} appearance ${appearance} }
Transform { translation 2 3 4 children [ USE PANEL ] }
`
    const result = compareReference(source)
    assert.equal(result.meshes.length, 2)
    assert.deepEqual(result.meshes[0].color, result.meshes[1].color)
    assert.deepEqual(result.meshes[1].attributes.position.array.slice(0, 3), [2000, 3000, 4000])
})

test('reused VRML geometry receives each Shape instance material independently', () => {
    const result = ReadVrmlFile(`#VRML V2.0 utf8
Shape { geometry DEF PANEL ${geometry} appearance ${appearance} }
Shape { geometry USE PANEL appearance Appearance { material Material { diffuseColor 0.1 0.6 0.9 } } }
`)
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 2)
    assert.notDeepEqual(result.meshes[0].color, result.meshes[1].color)
    assert.deepEqual(result.meshes[0].attributes, result.meshes[1].attributes)
})
