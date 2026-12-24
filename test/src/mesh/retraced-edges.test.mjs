import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { EdgeSampleChainUtils } from '../../../src/mesh/sampler/sampling/edge-sample-parameters.mjs'
import { PcurveWireOrder } from '../../../src/mesh/sampler/pcurves/wire-order.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const TAU = 2 * Math.PI
const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }

/**
 * Imports a face and compares it with its measures.
 * @param {Uint8Array} bytes STEP file.
 * @param {{area: number, border: number}} expected Size of the face.
 * @param {string} name Name of the case.
 * @param {object|null} [parameters=null] Import settings.
 * @returns {Promise<void>} Resolves after the comparison.
 */
async function assertFace(bytes, { area, border }, name, parameters = null) {
    const mesh = MeshMeasures.ofResult(await ReadStepFile(bytes, parameters))
    const message = `${name}: ${JSON.stringify({ area, border, mesh })}`
    assert.ok(Math.abs(mesh.area - area) < 0.015 * area, message)
    // An edge inside of the face has triangles on both sides, so it doesn't belong to the border.
    assert.ok(Math.abs(mesh.border - border) < 0.03 * border, message)
    assert.ok(mesh.folded < 0.005 * area, message)
}

/**
 * Writes a circular edge in the plane z = 0.
 * @param {GeneratedStepFaces} file File under construction.
 * @param {number[]} center X and Y of the center.
 * @param {number} radius Radius.
 * @param {number} start Angle of its only vertex.
 * @param {1|-1} direction 1 for a counterclockwise edge.
 * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge} Edge.
 */
function circle(file, [x, y], radius, start, direction) {
    const reference = [Math.cos(start), Math.sin(start), 0]
    const vertex = [x + radius * reference[0], y + radius * reference[1], 0]
    return file.arc([x, y, 0], radius, vertex, vertex, { axis: [0, 0, direction], reference })
}

/**
 * Moves the start of a closed wire.
 * @param {import('../helpers/generated-step-faces.mjs').DirectedEdge[]} wire Wire.
 * @param {number} turn Number of edges.
 * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge[]} The same wire from another edge on.
 */
function rotate(wire, turn) {
    return [...wire.slice(turn), ...wire.slice(0, turn)]
}

test('a planar wire reaches a hole along an edge that it walks twice', async () => {
    const holes = [
        { center: [0, 0], radius: 1 },
        { center: [1.2, 0.5], radius: 0.8 },
        { center: [0, 0], radius: 2.6 }
    ]
    for (const { center, radius } of holes) {
        for (const angle of [0, 0.4, 2, 4]) {
            for (const twist of [0, 0.3]) {
                for (let turn = 0; turn < 4; turn += 1) {
                    const file = new GeneratedStepFaces()
                    const inner = [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle), 0]
                    const outer = [3 * Math.cos(angle + twist), 3 * Math.sin(angle + twist), 0]
                    const slit = file.line(outer, inner)
                    const wire = [
                        circle(file, [0, 0], 3, angle + twist, 1),
                        slit,
                        circle(file, center, radius, angle, -1),
                        ...GeneratedStepFaces.reverse([slit])
                    ]
                    file.face(file.plane(), [rotate(wire, turn)])
                    const size = { area: Math.PI * (9 - radius ** 2), border: TAU * (3 + radius) }
                    await assertFace(file.bytes(), size, `Radius ${radius}, angle ${angle}, twist ${twist}, start ${turn}`, fine)
                }
            }
        }
    }
})

test('an edge that a planar wire walks out and straight back adds nothing to the face', async () => {
    const corners = [
        [-2, -2, 0],
        [2, -2, 0],
        [2, 2, 0],
        [-2, 2, 0]
    ]
    for (const length of [-1.5, -0.05, 0.6]) {
        for (const bend of [0, 0.3]) {
            for (const turn of [0, 1, 2, 4]) {
                for (const sameSense of [true, false]) {
                    const file = new GeneratedStepFaces()
                    const foot = [0.4, -2, 0]
                    /**
                     * Evaluates the edge that starts at the lower side of the square.
                     * @param {number} share Place on the edge, from 0 to 1.
                     * @returns {number[]} XYZ position.
                     */
                    const place = (share) => [foot[0] + bend * share ** 2, foot[1] + length * share, 0]
                    const spike = bend ? file.edge(file.interpolated(place, 0, 1, 12), place(0), place(1)) : file.line(foot, place(1))
                    const sides = [corners[1], corners[2], corners[3], corners[0]].map((end, index, ends) =>
                        file.line(index === 0 ? foot : ends[index - 1], end)
                    )
                    const wire = rotate([file.line(corners[0], foot), spike, ...GeneratedStepFaces.reverse([spike]), ...sides], turn)
                    file.face(file.plane(), [sameSense ? wire : GeneratedStepFaces.reverse(wire)], { sameSense })
                    await assertFace(file.bytes(), { area: 16, border: 16 }, `Length ${length}, bend ${bend}, start ${turn}, ${sameSense}`)
                }
            }
        }
    }
})

test('curved faces keep their size when a wire walks an edge twice', async () => {
    for (const [index, [support, name]] of WireCombinations.listRetraced().entries()) {
        // Each combination starts at another edge and looks to another side.
        for (const [turn, sameSense] of [
            [index % 3, index % 2 === 0],
            [3 + (index % 4), index % 2 === 1]
        ]) {
            const { bytes, ...size } = WireCombinations.retrace(support, name, { turn, sameSense })
            await assertFace(bytes, size, `${support}, ${name}, start ${turn}, ${sameSense}`, turn < 3 ? null : fine)
        }
    }
})

test('a wire keeps the edges that bound its face', () => {
    const cases = [
        // A seam is walked twice, but the band ends there. Without it, the wires would leave the surface open.
        ['cylinder', 'band with a seam', 4],
        ['spline torus', 'band with a seam', 4],
        ['sphere', 'patch', 4]
    ]
    for (const [support, name, count] of cases) {
        const [{ face }] = transferFaces(WireCombinations.build(support, name).bytes)
        assert.deepEqual(
            face.bounds.map((bound) => bound.edges.length),
            [count],
            `${support}, ${name}`
        )
    }
    // Only an edge out and back: there is nothing else that could bound the face.
    const file = new GeneratedStepFaces()
    const edge = file.line([0, 0, 0], [1, 0, 0])
    file.face(file.plane(), [[edge, ...GeneratedStepFaces.reverse([edge])]])
    const [{ face }] = transferFaces(file.bytes())
    assert.equal(face.bounds[0].edges.length, 2)
})

test('a wire loses the edges that enclose nothing', () => {
    for (const name of ['patch with a spike', 'patch with a cut', 'band with a seam and a cut']) {
        const [{ face }] = transferFaces(WireCombinations.retrace('cylinder', name).bytes)
        assert.deepEqual(
            face.bounds.map((bound) => bound.edges.length),
            [5],
            name
        )
    }
})

test('a ring stays behind the slit that leads back to it', () => {
    // The slit leads up to a hole and back. The outline is closed before the ring follows, and the ring ends one period further.
    const outline = [
        [0, 0],
        [0, 1],
        [0, 2],
        [1, 2],
        [1, 1],
        [0, 1]
    ]
    for (const noise of [0, 1e-17]) {
        const begins = [...outline, [noise, noise]]
        const ends = [...outline.slice(1), [noise, 0], [TAU, 0]]
        assert.deepEqual(PcurveWireOrder.resolvePcurveWireOrder(begins, ends), [1, 2, 3, 4, 5, 6, 7], `Noise ${noise}`)
    }
})

test('two halves of a circle and a slit meet at their common vertex', () => {
    const [first, second, inner] = [
        [1, 0],
        [-1, 0],
        [0.3, 0]
    ]
    const walks = [
        [first, second],
        [second, first],
        [first, inner],
        [inner, inner],
        [inner, first]
    ]
    for (let turn = 0; turn < walks.length; turn += 1) {
        const chains = [...walks.slice(turn), ...walks.slice(0, turn)].map((points) => ({
            samples: points.map((uv) => ({ uv: uv.slice() }))
        }))
        const healed = EdgeSampleChainUtils.healOwnedEndpointCopies(chains)
        for (const [index, { samples }] of healed.entries()) {
            const next = healed[(index + 1) % healed.length].samples[0]
            assert.deepEqual(samples.at(-1).uv, next.uv, `Start ${turn}, edge ${index}`)
        }
    }
})
