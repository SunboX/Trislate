import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { PlanarWireExplorer } from '../../../src/brep/planar/wires/wire-explorer.mjs'
import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }

/**
 * Imports a face and compares it with its measures.
 * @param {Uint8Array} bytes STEP file.
 * @param {{area: number, border: number}} expected Size of the face.
 * @param {string} name Name of the case.
 * @param {object|null} parameters Import settings.
 * @returns {Promise<void>} Resolves after the comparison.
 */
async function assertFace(bytes, { area, border }, name, parameters) {
    const mesh = MeshMeasures.ofResult(await ReadStepFile(bytes, parameters))
    const message = `${name}: ${JSON.stringify({ area, border, mesh })}`
    assert.ok(Math.abs(mesh.area - area) < 0.02 * area, message)
    assert.ok(Math.abs(mesh.border - border) < 0.03 * border, message)
    assert.ok(mesh.folded < 0.005 * area, message)
}

test('faces keep their size when two parts or two holes touch each other at a vertex', async () => {
    for (const [index, [support, name]] of WireCombinations.listTouching().entries()) {
        // Each combination starts at another edge and looks to another side.
        for (const [turn, sameSense, parameters] of [
            [index % 4, index % 2 === 0, null],
            [4 + (index % 4), index % 2 === 1, fine]
        ]) {
            const { bytes, ...size } = WireCombinations.touch(support, name, { turn, sameSense })
            await assertFace(bytes, size, `${support}, ${name}, start ${turn}, ${sameSense}`, parameters)
        }
    }
})

test('a slit to a hole and a strip without width can begin at the same vertex', async () => {
    const supports = {
        plane: { write: (file) => file.plane(), place: (x, y) => [x, y, 0] },
        cylinder: {
            write: (file) => file.add(`CYLINDRICAL_SURFACE('',${file.placement()},2.)`),
            place: (x, y) => [2 * Math.cos(x / 2), 2 * Math.sin(x / 2), y]
        }
    }
    const [foot, tip] = [
        [1, 0],
        [1, -1]
    ]
    const hole = [
        [2, 1],
        [2, 2],
        [3, 2],
        [3, 1]
    ]
    const others = [foot, [4, 0], [4, 3], [0, 3], [0, 0], foot]
    for (const [support, { write, place }] of Object.entries(supports)) {
        for (const isStripFirst of [true, false]) {
            for (let turn = 0; turn < 13; turn += 1) {
                const file = new GeneratedStepFaces()
                /**
                 * Writes an edge along a straight line of the parameter plane.
                 * @param {number[]} start First corner.
                 * @param {number[]} end Last corner.
                 * @param {number} [spans=12] Number of polynomial pieces.
                 * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge} Spline edge.
                 */
                const connect = (start, end, spans = 12) => {
                    /**
                     * Evaluates the edge.
                     * @param {number} share Place on the edge, from 0 to 1.
                     * @returns {number[]} XYZ position.
                     */
                    const evaluate = (share) => place(...start.map((value, axis) => value + share * (end[axis] - value)))
                    return file.edge(file.interpolated(evaluate, 0, 1, spans), evaluate(0), evaluate(1))
                }
                const slit = connect(foot, hole[0])
                const walk = [
                    slit,
                    ...hole.map((corner, index) => connect(corner, hole[(index + 1) % 4])),
                    ...GeneratedStepFaces.reverse([slit])
                ]
                // The strip leaves the face on one edge and comes back on another one at the same place.
                const strip = [connect(foot, tip), connect(tip, foot, 6)]
                const sides = others.slice(1).map((corner, index) => connect(others[index], corner))
                const wire = [...(isStripFirst ? [...strip, ...walk] : [...walk, ...strip]), ...sides]
                const turned = [...wire.slice(turn), ...wire.slice(0, turn)]
                const sameSense = turn % 2 === 0
                file.face(write(file), [sameSense ? turned : GeneratedStepFaces.reverse(turned)], { sameSense })
                const name = `${support}, ${isStripFirst ? 'strip' : 'slit'} first, start ${turn}`
                await assertFace(file.bytes(), { area: 11, border: 18 }, name, turn % 3 ? null : fine)
            }
        }
    }
})

test('a wire is walked over all its edges when it returns to its first vertex on the way', () => {
    const corners = [
        [1, 0],
        [2, 1],
        [2, 2],
        [3, 2],
        [3, 1],
        [4, 0],
        [4, 3],
        [0, 3],
        [0, 0]
    ]
    // The second edge leads from the outline to the hole, and the seventh one is the same edge in the other direction.
    const nodes = [8, 0, 1, 2, 3, 4, 1, 0, 5, 6, 7]
    const wire = nodes.map((from, index) => {
        const to = nodes[(index + 1) % nodes.length]
        const reversed = index === 6
        const [start, end] = (reversed ? [to, from] : [from, to]).map((node) => corners[node])
        const length = Math.hypot(end[0] - start[0], end[1] - start[1])
        const direction = start.map((value, axis) => (end[axis] - value) / length)
        return {
            id: `${Math.min(from, to)}-${Math.max(from, to)}`,
            curve: { type: 'line' },
            range: [0, length],
            reversed,
            startVertexId: from,
            endVertexId: to,
            /**
             * Evaluates the edge.
             * @param {number} parameter Distance from its start.
             * @returns {number[]} Point.
             */
            value2d: (parameter) => start.map((value, axis) => value + direction[axis] * parameter)
        }
    })
    // From any other corner of the hole, the smaller angle leads around the hole only.
    for (const turn of [0, 1, 2, 6, 7, 8, 9, 10]) {
        const turned = [...wire.slice(turn), ...wire.slice(0, turn)]
        const { edges, complete, available } = PlanarWireExplorer.exploreWire(turned)
        assert.deepEqual({ complete, available }, { complete: true, available: true }, `Start ${turn}`)
        assert.deepEqual(new Set(edges), new Set(wire), `Start ${turn}`)
        assert.equal(edges[0], turned[0])
        assert.ok(edges.every((edge, index) => edge.endVertexId === edges[(index + 1) % edges.length].startVertexId))
    }
})

test('a repeated link is a slit where it lies in the material, whatever else begins at its corner', () => {
    const uvs = [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
        // Common corner of both links on the left side, then the hole and the far end of the strip.
        [0, 2],
        [1.5, 1.5],
        [2.5, 1.5],
        [2, 2.5],
        [-1, 2]
    ]
    const slit = [4, 5, 7, 6, 5]
    const strip = [4, 8]
    for (const inserted of [
        [...slit, ...strip],
        [...strip, ...slit]
    ]) {
        const nodes = [0, 1, 2, 3, ...inserted, 4]
        for (let turn = 0; turn < nodes.length; turn += 1) {
            const turned = [...nodes.slice(turn), ...nodes.slice(0, turn)]
            const frontier = turned.map((node, index) => [node, turned[(index + 1) % turned.length]])
            const slits = BoundaryConstraintEdges.findSlits(uvs, frontier)
            assert.deepEqual([...slits], [BoundaryConstraintEdges.edgeKey(4, 5)], turned.join())
        }
    }
})
