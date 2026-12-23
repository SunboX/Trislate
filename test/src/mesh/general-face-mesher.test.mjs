import assert from 'node:assert/strict'
import test from 'node:test'
import { GeneralFaceMesher } from '../../../src/mesh/sampler/general/face-mesher.mjs'
import { SurfaceChart } from '../../../src/mesh/sampler/general/surface-chart.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { RevolvedPatch } from '../helpers/revolved-patch.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const DEFLECTION = 0.02
const CHECKED_TRIANGLES = 60
const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: DEFLECTION, angularDeflection: 0.2 }

/**
 * Meshes a face without any specialized sampler.
 * @param {Uint8Array} bytes STEP file with one face.
 * @param {object} [changes={}] Changed meshing settings.
 * @returns {{sample: object, surface: object, settings: object}} Mesh with its inputs.
 */
function mesh(bytes, changes = {}) {
    const [{ face, surface, settings }] = transferFaces(bytes, parameters)
    return { sample: GeneralFaceMesher.sample(face, surface, { ...settings, ...changes }), surface, settings }
}

/**
 * Builds a cylinder of radius 2 with one face.
 * @param {(patch: RevolvedPatch) => import('../helpers/generated-step-faces.mjs').DirectedEdge[][]} writeWires Writer for the wires.
 * @returns {Uint8Array} STEP file.
 */
function cylinder(writeWires) {
    const file = new GeneratedStepFaces()
    const patch = RevolvedPatch.straight(file, [2, 0], [2, 1])
    file.face(file.add(`CYLINDRICAL_SURFACE('',${file.placement()},2.)`), writeWires(patch))
    return file.bytes()
}

for (const [support, name] of WireCombinations.list()) {
    test(`the general mesher covers a face between its wires: ${support}, ${name}`, () => {
        for (const orientation of [
            { start: 0.4, sameSense: true },
            { start: -0.6, sameSense: false }
        ]) {
            const { bytes, area, vector, border } = WireCombinations.build(support, name, orientation)
            const { sample, surface, settings } = mesh(bytes)
            const measures = MeshMeasures.ofSample(sample)
            const message = JSON.stringify({ orientation, expected: { area, vector, border }, measures })
            assert.ok(Math.abs(measures.area - area) < 0.01 * area, message)
            // A doubled sphere has both normals at every place. The general mesher takes the one for which the wire runs the right way.
            const direction = support === 'revolved diameter circle' && name === 'surface with a hole' ? -1 : 1
            assert.ok(Math.hypot(...vector.map((value, axis) => direction * value - measures.vector[axis])) < 0.01 * area, message)
            assert.ok(Math.abs(measures.border - border) < 0.005 * border, message)
            assert.equal(measures.folded, 0, message)
            const chart = new SurfaceChart(surface, 1e-3 * DEFLECTION)
            const step = 3 * Math.ceil(sample.indices.length / 3 / CHECKED_TRIANGLES)
            for (let index = 0; index < sample.indices.length; index += step) {
                const corners = sample.indices.slice(index, index + 3).map((node) => sample.positions[node])
                const center = corners[0].map((value, axis) => (value + corners[1][axis] + corners[2][axis]) / 3)
                const { position } = chart.evaluate(chart.project(center))
                const gap = Math.hypot(...center.map((value, axis) => value - position[axis]))
                // Triangles at a wire use its shared polygon, which has the same deflection.
                assert.ok(gap <= 2 * settings.faceChordTolerance, `${support}, ${name}: ${gap}`)
            }
        }
    })
}

test('the general mesher keeps the normals of a spline surface at its poles', () => {
    const { sample } = mesh(WireCombinations.build('spline sphere', 'surface with a hole').bytes)
    for (const height of [-3, 3]) {
        const poles = sample.positions.flatMap((position, node) => (Math.abs(position[2] - height) < 1e-9 ? [node] : []))
        assert.ok(poles.length > 0)
        for (const node of poles) {
            // At this place all meridians meet, and the derivative along the parallels vanishes.
            assert.ok(sample.normals[node][2] * Math.sign(height) > 0.99999, String(sample.normals[node]))
        }
    }
})

test('the general mesher leaves faces empty whose wires do not bound one region', () => {
    const { reverse } = GeneratedStepFaces
    const outer = (patch) => patch.rectangle([0.4, 2.6], [0, 3])
    const cases = {
        'open wire': cylinder((patch) => [outer(patch).slice(0, 3)]),
        'hole inside a hole': cylinder((patch) => [
            outer(patch),
            reverse(patch.rectangle([0.7, 2.2], [0.5, 2.5])),
            reverse(patch.rectangle([1, 1.8], [1, 2]))
        ]),
        'hole that crosses the outer wire': cylinder((patch) => [outer(patch), reverse(patch.rectangle([2, 3], [1, 2]))]),
        'hole outside the outer wire': cylinder((patch) => [outer(patch), reverse(patch.rectangle([3, 3.6], [1, 2]))])
    }
    for (const [name, bytes] of Object.entries(cases)) {
        assert.equal(mesh(bytes).sample.indices.length, 0, name)
    }
    const valid = cylinder((patch) => [outer(patch)])
    assert.ok(mesh(valid).sample.indices.length > 0)
    assert.equal(mesh(valid, { faceChordTolerance: 0 }).sample.indices.length, 0)
})

test('another mesh is replaced only when it does not cover the face', () => {
    const { bytes, area } = WireCombinations.build('cylinder', 'patch with a hole')
    const [{ face, surface, settings }] = transferFaces(bytes, parameters)
    const complete = (sample) => GeneralFaceMesher.complete(face, surface, settings, sample)
    const correct = GeneralFaceMesher.sample(face, surface, settings)
    assert.equal(complete(correct), correct)
    assert.equal(GeneralFaceMesher.complete(face, null, settings, correct), correct)

    const empty = { positions: [], normals: [], indices: [] }
    const filled = mesh(WireCombinations.build('cylinder', 'patch').bytes).sample
    for (const wrong of [empty, filled, { ...correct, indices: correct.indices.slice(0, -30) }]) {
        const { area: replaced } = MeshMeasures.ofSample(complete(wrong))
        assert.ok(Math.abs(replaced - area) < 0.01 * area, String(replaced))
    }

    // Nothing is better than a mesh of a face that has no region.
    const [open] = transferFaces(
        cylinder((patch) => [patch.rectangle([0.4, 2.6], [0, 3]).slice(0, 3)]),
        parameters
    )
    assert.equal(GeneralFaceMesher.complete(open.face, open.surface, open.settings, filled), filled)
})

test('a mesh that fills a hole twice is replaced, and a hole in the wrong direction is not', () => {
    const file = (boundSenses) => {
        const step = new GeneratedStepFaces()
        const patch = RevolvedPatch.straight(step, [2, 0], [2, 1])
        const wires = [patch.rectangle([0.4, 2.6], [0, 3]), GeneratedStepFaces.reverse(patch.rectangle([1, 1.6], [1, 2]))]
        step.face(step.add(`CYLINDRICAL_SURFACE('',${step.placement()},2.)`), wires, { boundSenses })
        return transferFaces(step.bytes(), parameters)[0]
    }
    const { face, surface, settings } = file([true, true])
    const correct = GeneralFaceMesher.sample(face, surface, settings)
    const inside = mesh(cylinder((patch) => [patch.rectangle([1, 1.6], [1, 2])])).sample
    const offset = correct.positions.length
    // The hole is covered once by the mesh around it and once by an island of its own.
    const island = {
        positions: [...correct.positions, ...inside.positions],
        normals: [...correct.normals, ...inside.normals],
        indices: [...correct.indices, ...Array.from({ length: 2 }, () => inside.indices.map((node) => node + offset)).flat()]
    }
    const expected = MeshMeasures.ofSample(correct).area
    assert.ok(MeshMeasures.ofSample(island).area > 1.1 * expected)
    const repaired = GeneralFaceMesher.complete(face, surface, settings, island)
    assert.ok(Math.abs(MeshMeasures.ofSample(repaired).area - expected) < 1e-6)

    const wrong = file([true, false])
    assert.equal(GeneralFaceMesher.complete(wrong.face, wrong.surface, wrong.settings, correct), correct)
})

test('coarse polygons that collapse to a parallel leave a face empty', () => {
    // Both arcs end at the same height, so that three nodes on a circle are all that remains of the face.
    const file = new GeneratedStepFaces()
    const patch = RevolvedPatch.straight(file, [2, 0], [2, 1])
    const [start, end] = [patch.point(0.4, 0.5), patch.point(1.6, 0.5)]
    const lower = patch.parallel(0.5, 0.4, 1.6)
    file.face(file.add(`CYLINDRICAL_SURFACE('',${file.placement()},2.)`), [[lower, file.line(end, start)]])
    const [{ face, surface, settings }] = transferFaces(file.bytes(), parameters)
    assert.equal(GeneralFaceMesher.sample(face, surface, settings).indices.length, 0)
})

test('the general mesher finds a wave whose ends and middle lie on one line', () => {
    const file = new GeneratedStepFaces()
    // The profile swings once around a cylinder of radius 3. No wire follows it, because both wires are rings.
    const patch = RevolvedPatch.cubic(file, [
        [3, 0],
        [4.4, 2],
        [1.6, 4],
        [3, 6]
    ])
    file.face(patch.revolution(), [[patch.parallel(0)], [patch.parallel(1, 2 * Math.PI, 0)]])
    const [{ face, surface, settings }] = transferFaces(file.bytes(), parameters)
    const { area } = MeshMeasures.ofSample(GeneralFaceMesher.sample(face, surface, settings))
    const expected = patch.measure([0, 2 * Math.PI], [0, 1]).area
    assert.ok(Math.abs(area - expected) < 0.01 * expected, `${area} instead of ${expected}`)
})

test('a twisted surface between straight wires gets a limited number of triangles', () => {
    // On z = x * y, all wires are straight lines without inner nodes, although the normal turns by 76 degrees along each of them.
    const file = new GeneratedStepFaces()
    const corners = [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4]
    ].map(([x, y]) => [x, y, x * y])
    const [first, second, third, fourth] = corners.map((corner) => file.point(corner))
    const surface = file.add(
        `B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((${first},${fourth}),(${second},${third})),.UNSPECIFIED.,.F.,.F.,.F.,` +
            '(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)'
    )
    file.face(surface, [corners.map((corner, index) => file.line(corner, corners[(index + 1) % 4]))])
    const [transferred] = transferFaces(file.bytes(), parameters)
    const sample = GeneralFaceMesher.sample(transferred.face, transferred.surface, transferred.settings)
    const steps = 400
    let expected = 0
    for (let row = 0; row < steps; row += 1) {
        for (let column = 0; column < steps; column += 1) {
            const [x, y] = [row, column].map((index) => (4 * (index + 0.5)) / steps)
            expected += Math.hypot(1, x, y) * (4 / steps) ** 2
        }
    }
    const { area, folded } = MeshMeasures.ofSample(sample)
    assert.ok(Math.abs(area - expected) < 0.01 * expected, `${area} instead of ${expected}`)
    assert.equal(folded, 0)
    assert.ok(sample.indices.length / 3 < 3000, String(sample.indices.length / 3))
})
