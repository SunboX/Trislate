import assert from 'node:assert/strict'
import test from 'node:test'

import { ReadStepFile } from '../../../src/index.mjs'
import { isInvertedClosedShell } from '../../../src/mesh/serialization/solid-orientation.mjs'

const corners = [
    [0, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
    [0, 2, 0],
    [0, 0, 2],
    [2, 0, 2],
    [2, 2, 2],
    [0, 2, 2]
]
// Corner loops in counterclockwise order around the outward normal.
const sides = [
    { loop: [0, 3, 2, 1], normal: [0, 0, -1], axis: [1, 0, 0] },
    { loop: [4, 5, 6, 7], normal: [0, 0, 1], axis: [1, 0, 0] },
    { loop: [0, 1, 5, 4], normal: [0, -1, 0], axis: [1, 0, 0] },
    { loop: [2, 3, 7, 6], normal: [0, 1, 0], axis: [1, 0, 0] },
    { loop: [0, 4, 7, 3], normal: [-1, 0, 0], axis: [0, 1, 0] },
    { loop: [1, 2, 6, 5], normal: [1, 0, 0], axis: [0, 1, 0] }
]

/**
 * Writes a cube as a solid.
 * @param {{inward?: boolean, faces?: number}} [options] Whether all faces look inwards, and how many faces the shell has.
 * @returns {Uint8Array} STEP exchange.
 */
function cubeSolid({ inward = false, faces = sides.length } = {}) {
    const lines = []
    /**
     * Appends one entity.
     * @param {string} text Entity without its number.
     * @returns {string} Reference to the entity.
     */
    const add = (text) => {
        lines.push(`#${lines.length + 1}=${text};`)
        return `#${lines.length}`
    }
    const points = corners.map((point) => add(`CARTESIAN_POINT('',(${point.map((value) => value.toFixed(1)).join(',')}))`))
    const vertices = points.map((point) => add(`VERTEX_POINT('',${point})`))
    const edges = new Map()
    const shellFaces = sides.slice(0, faces).map(({ loop, normal, axis }) => {
        const order = inward ? loop.toReversed() : loop
        const uses = order.map((first, index) => {
            const last = order[(index + 1) % order.length]
            const low = Math.min(first, last)
            const high = Math.max(first, last)
            const key = `${low}:${high}`
            if (!edges.has(key)) {
                const direction = corners[high].map((value, coordinate) => ((value - corners[low][coordinate]) / 2).toFixed(1))
                const vector = add(`VECTOR('',${add(`DIRECTION('',(${direction.join(',')}))`)},1.0)`)
                edges.set(key, add(`EDGE_CURVE('',${vertices[low]},${vertices[high]},${add(`LINE('',${points[low]},${vector})`)},.T.)`))
            }
            return add(`ORIENTED_EDGE('',*,*,${edges.get(key)},${first === low ? '.T.' : '.F.'})`)
        })
        const bound = add(`FACE_OUTER_BOUND('',${add(`EDGE_LOOP('',(${uses.join(',')}))`)},.T.)`)
        const z = add(`DIRECTION('',(${normal.map((value) => (inward ? -value : value).toFixed(1)).join(',')}))`)
        const x = add(`DIRECTION('',(${axis.map((value) => value.toFixed(1)).join(',')}))`)
        return add(`ADVANCED_FACE('',(${bound}),${add(`PLANE('',${add(`AXIS2_PLACEMENT_3D('',${points[loop[0]]},${z},${x})`)})`)},.T.)`)
    })
    const solid = add(`MANIFOLD_SOLID_BREP('body',${add(`CLOSED_SHELL('',(${shellFaces.join(',')}))`)})`)
    const context = add("APPLICATION_CONTEXT('design')")
    const product = add(`PRODUCT('part','part','',(${add(`PRODUCT_CONTEXT('',${context},'mechanical')`)}))`)
    const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
    const definition = add(
        `PRODUCT_DEFINITION('','',${formation},${add(`PRODUCT_DEFINITION_CONTEXT('part definition',${context},'design')`)})`
    )
    const shape = add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
    const unit = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    const units = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${unit}))REPRESENTATION_CONTEXT('','3D'))`)
    add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${units})`)})`)
    return new TextEncoder().encode(
        `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`
    )
}

/**
 * Adds up the signed volume below all triangles and checks the node normals against them.
 * @param {object} mesh Public mesh.
 * @returns {number} Signed volume.
 */
function signedVolume(mesh) {
    const positions = mesh.attributes.position.array
    const normals = mesh.attributes.normal.array
    const indices = mesh.index.array
    let volume = 0
    for (let offset = 0; offset < indices.length; offset += 3) {
        const [a, b, c] = [0, 1, 2].map((corner) => positions.slice(indices[offset + corner] * 3, indices[offset + corner] * 3 + 3))
        const u = b.map((value, axis) => value - a[axis])
        const v = c.map((value, axis) => value - a[axis])
        const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        const normal = normals.slice(indices[offset] * 3, indices[offset] * 3 + 3)
        assert.ok(cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2] > 0)
        volume += (a[0] * cross[0] + a[1] * cross[1] + a[2] * cross[2]) / 6
    }
    return volume
}

test('a solid whose closed shell looks inwards is turned around', async () => {
    for (const inward of [false, true]) {
        const result = await ReadStepFile(cubeSolid({ inward }), null)
        assert.equal(result.success, true)
        assert.equal(result.meshes.length, 1)
        assert.ok(Math.abs(signedVolume(result.meshes[0]) - 8) < 1e-12)
    }
})

test('an open shell keeps its orientation', async () => {
    const outward = await ReadStepFile(cubeSolid({ faces: 5 }), null)
    const inward = await ReadStepFile(cubeSolid({ faces: 5, inward: true }), null)
    assert.ok(signedVolume(outward.meshes[0]) > 0)
    assert.ok(signedVolume(inward.meshes[0]) < 0)
})

test('a shell whose faces contradict each other keeps its orientation', () => {
    /**
     * Triangulates the cube sides.
     * @param {Set<number>} inward Sides that look inwards.
     * @returns {{face: object, sample: {positions: number[][], indices: number[]}}[]} Sampled faces.
     */
    const shell = (inward) =>
        sides.map(({ loop }, side) => ({
            face: { bounds: [] },
            sample: {
                positions: loop.map((corner) => corners[corner]),
                indices: inward.has(side) ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]
            }
        }))
    assert.equal(isInvertedClosedShell(shell(new Set())), false)
    assert.equal(isInvertedClosedShell(shell(new Set([0, 1, 2, 3, 4, 5]))), true)
    for (let outward = 0; outward < sides.length; outward += 1) {
        assert.equal(isInvertedClosedShell(shell(new Set([0, 1, 2, 3, 4, 5].filter((side) => side !== outward)))), false)
    }
})

test('a probe line that only meets borders or degenerate triangles decides nothing', () => {
    const face = { bounds: [] }
    assert.equal(isInvertedClosedShell([]), false)
    assert.equal(isInvertedClosedShell([{ face, sample: null }]), false)
    assert.equal(
        isInvertedClosedShell([
            {
                face,
                sample: {
                    positions: [
                        [0, 0, 0],
                        [1, 0, 0],
                        [2, 0, 0]
                    ],
                    indices: [0, 1, 2]
                }
            }
        ]),
        false
    )
})
