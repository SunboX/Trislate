import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { RecoveryGeometry } from '../helpers/finite-geometry-recovery.mjs'

const SQUARE = '((1,2,3),(1,3,4))'

/** Writes AP242 triangulations that no face, shell or solid owns. */
class TriangulatedGeometry extends RecoveryGeometry {
    /**
     * Stores the corners of a square of two millimetres.
     * @param {number} z Height of the square.
     * @returns {string} Coordinates list reference.
     */
    square(z) {
        return this.add(`COORDINATES_LIST('',4,((0.,0.,${z}.),(2.,0.,${z}.),(2.,2.,${z}.),(0.,2.,${z}.)))`)
    }

    /**
     * Adds an item with the color of its own style.
     * @param {string} text STEP entity constructor of the item.
     * @param {number[]} color Red, green and blue between 0 and 1.
     * @returns {string} Item reference.
     */
    styled(text, color) {
        const item = this.add(text)
        const fill = this.add(
            `FILL_AREA_STYLE_COLOUR('',${this.add(`COLOUR_RGB('',${color.map((value) => value.toFixed(3)).join(',')})`)})`
        )
        const area = this.add(`SURFACE_STYLE_FILL_AREA(${this.add(`FILL_AREA_STYLE('',(${fill}))`)})`)
        const side = this.add(`SURFACE_STYLE_USAGE(.BOTH.,${this.add(`SURFACE_SIDE_STYLE('',(${area}))`)})`)
        this.add(`STYLED_ITEM('',(${this.add(`PRESENTATION_STYLE_ASSIGNMENT((${side}))`)}),${item})`)
        return item
    }

    /**
     * Reads a tessellated representation of the given items.
     * @param {string[]} items Direct members of the representation.
     * @returns {Promise<import('../../../src/api/types.mjs').ImportResult>} Imported scene.
     */
    read(items) {
        return ReadStepFile(
            this.document(items, 'TESSELLATED_SHAPE_REPRESENTATION', { schema: 'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF' })
        )
    }
}

/**
 * Lists the triangle range of every face, with whether it has a color of its own.
 * @param {import('../../../src/api/types.mjs').ImportMesh} mesh Imported mesh.
 * @returns {[number, number, boolean][]} First and last triangle, and the color flag.
 */
function faceRanges(mesh) {
    return mesh.brep_faces.map((face) => [face.first, face.last, face.color !== null])
}

test('free triangulated surface sets form one mesh with one colored face each', async () => {
    const model = new TriangulatedGeometry()
    const result = await model.read([
        model.styled(`TRIANGULATED_SURFACE_SET('',${model.square(0)},4,(),(),${SQUARE})`, [1, 0, 0]),
        model.add(`TRIANGULATED_SURFACE_SET('',${model.square(3)},4,(),(),((1,2,3)))`),
        model.styled(`TRIANGULATED_SURFACE_SET('',${model.square(5)},4,((0.,0.,1.)),(),${SQUARE})`, [0, 0, 1])
    ])
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 1)
    assert.deepEqual(result.root.children[0].meshes, [0])
    const [mesh] = result.meshes
    assert.deepEqual(faceRanges(mesh), [
        [0, 1, true],
        [2, 2, false],
        [3, 4, true]
    ])
    assert.deepEqual(
        [mesh.brep_faces[0].color, mesh.brep_faces[2].color],
        [
            [1, 0, 0],
            [0, 0, 1]
        ]
    )
    assert.deepEqual(mesh.index.array, [0, 1, 2, 0, 2, 3, 4, 5, 6, 8, 9, 10, 8, 10, 11])
    assert.deepEqual(
        mesh.attributes.position.array.filter((_, index) => index % 3 === 2),
        [0, 0, 0, 0, 3, 3, 3, 3, 5, 5, 5, 5]
    )
    assert.ok(mesh.attributes.normal.array.every((value, index) => value === (index % 3 === 2 ? 1 : 0)))
})

test('strips and fans of a complex surface set start behind its node list', async () => {
    const model = new TriangulatedGeometry()
    const corners = model.add("COORDINATES_LIST('',5,((9.,9.,9.),(0.,0.,0.),(0.,1.,0.),(1.,0.,0.),(1.,1.,0.)))")
    const { meshes } = await model.read([
        model.add(`COMPLEX_TRIANGULATED_SURFACE_SET('',${corners},4,(),(2,3,4,5),((1,2,3,4)),((1,3,4,2)))`)
    ])
    assert.deepEqual(meshes[0].index.array, [0, 2, 1, 1, 2, 3, 0, 3, 2, 0, 1, 3])
    assert.deepEqual(meshes[0].attributes.position.array, [0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0])
})

test('the declared largest index neither cuts off nodes nor rejects a triangulation', async () => {
    for (const [name, link] of [
        ['TRIANGULATED_SURFACE_SET', ''],
        ['TRIANGULATED_FACE', '$,']
    ]) {
        for (const largest of [3, 4, 5]) {
            const model = new TriangulatedGeometry()
            const { meshes } = await model.read([model.add(`${name}('',${model.square(0)},${largest},(),${link}(),${SQUARE})`)])
            assert.equal(meshes[0].attributes.position.array.length, 12, `${name} ${largest}`)
            assert.deepEqual(meshes[0].index.array, [0, 1, 2, 0, 2, 3], `${name} ${largest}`)
        }
    }
})

test('triangulated faces keep the color of their own style, alone and in a shell', async () => {
    for (const inShell of [false, true]) {
        const model = new TriangulatedGeometry()
        const faces = [
            model.styled(`TRIANGULATED_FACE('',${model.square(0)},4,(),$,(),${SQUARE})`, [0, 1, 0]),
            model.add(`TRIANGULATED_FACE('',${model.square(3)},4,(),$,(),${SQUARE})`)
        ]
        const { meshes } = await model.read(inShell ? [model.add(`TESSELLATED_SHELL('',(${faces.join(',')}),$)`)] : faces)
        assert.equal(meshes.length, 1)
        assert.equal(meshes[0].color, undefined)
        assert.deepEqual(meshes[0].brep_faces[0].color, [0, 1, 0])
        assert.deepEqual(faceRanges(meshes[0]), [
            [0, 1, true],
            [2, 3, false]
        ])
    }
})

test('a triangulated face that a shell owns is not repeated as a free face', async () => {
    const model = new TriangulatedGeometry()
    const face = model.add(`TRIANGULATED_FACE('',${model.square(0)},4,(),$,(),${SQUARE})`)
    const set = model.add(`TRIANGULATED_SURFACE_SET('',${model.square(3)},4,(),(),${SQUARE})`)
    const { meshes } = await model.read([face, set, set, model.add(`TESSELLATED_SHELL('',(${face}),$)`)])
    assert.deepEqual(
        meshes.map((mesh) => mesh.attributes.position.array[2]),
        [0, 3]
    )
    assert.deepEqual(
        meshes.map((mesh) => mesh.index.array.length / 3),
        [2, 2]
    )
})

test('unreadable coordinates and triangles are left out of a surface set', async () => {
    const model = new TriangulatedGeometry()
    const broken = model.add("COORDINATES_LIST('',3,((0.,0.,0.),(1.,0.),(1.,1.,0.)))")
    const { success, meshes } = await model.read([
        model.add(`TRIANGULATED_SURFACE_SET('',${broken},3,(),(),((1,2,3)))`),
        model.add("TRIANGULATED_SURFACE_SET('',$,3,(),(),((1,2,3)))"),
        model.add(`TRIANGULATED_SURFACE_SET('',${model.square(0)},4,(),(),((1,2,3),(1,3,9),(1,3)))`)
    ])
    assert.equal(success, true)
    assert.equal(meshes.length, 1)
    assert.deepEqual(meshes[0].index.array, [0, 1, 2])
})
