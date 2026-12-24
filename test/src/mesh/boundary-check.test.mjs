import assert from 'node:assert/strict'
import test from 'node:test'
import { BoundaryCheck } from '../../../src/mesh/sampler/general/boundary-check.mjs'
import { GeneralFaceMesher } from '../../../src/mesh/sampler/general/face-mesher.mjs'
import { SurfaceChart } from '../../../src/mesh/sampler/general/surface-chart.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { RevolvedPatch } from '../helpers/revolved-patch.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }

/**
 * Transfers and meshes a generated file with one face.
 * @param {Uint8Array} bytes STEP file.
 * @param {object} [changes={}] Changed import settings.
 * @returns {{sample: object, check: BoundaryCheck, settings: object}} Correct mesh and the check of its face.
 */
function prepare(bytes, changes = {}) {
    const [{ face, surface, settings }] = transferFaces(bytes, { ...parameters, ...changes })
    return { sample: GeneralFaceMesher.sample(face, surface, settings), check: new BoundaryCheck(face, surface, settings), settings }
}

/**
 * Turns all triangles of a mesh.
 * @param {{positions: number[][], indices: number[]}} sample Mesh.
 * @returns {{positions: number[][], indices: number[]}} The same places with the opposite direction.
 */
function turn({ positions, indices }) {
    return { positions, indices: indices.toReversed() }
}

/**
 * Builds a band on a torus between two parallels of the same radius.
 * @param {number[]} vs First and last angle of the profile.
 * @returns {Uint8Array} STEP file.
 */
function groove([first, last]) {
    const file = new GeneratedStepFaces()
    const patch = RevolvedPatch.circular(file, 5, 1.2)
    const wires = [[patch.parallel(first)], [patch.parallel(last, 2 * Math.PI, 0)]]
    file.face(file.add(`TOROIDAL_SURFACE('',${file.placement()},5.,1.2)`), wires)
    return file.bytes()
}

test('a mesh from wire to wire fits in both directions of its triangles', () => {
    for (const support of ['cylinder', 'torus', 'spline sphere', 'revolved spline']) {
        const { sample, check } = prepare(WireCombinations.build(support, 'patch with two holes').bytes)
        for (const mesh of [sample, turn(sample)]) {
            const result = check.compare(mesh)
            assert.equal(result.endsAtWires, true, support)
            assert.equal(result.hasReversedWire, false, support)
            assert.ok(result.gap < 1e-9, `${support}: ${result.gap}`)
        }
    }
})

test('a mesh does not fit when it covers a hole, misses a part or covers a part twice', () => {
    const { sample, check } = prepare(WireCombinations.build('cylinder', 'patch with a hole').bytes)
    const { sample: filled } = prepare(WireCombinations.build('cylinder', 'patch').bytes)
    const part = 3 * Math.floor(sample.indices.length / 30)
    for (const wrong of [
        filled,
        { ...sample, indices: sample.indices.slice(part) },
        { ...sample, indices: [...sample.indices, ...sample.indices.slice(0, part)] }
    ]) {
        assert.equal(check.compare(wrong).endsAtWires, false)
    }
})

test('a mesh fits when its border has other nodes than the wires', () => {
    const { bytes } = WireCombinations.build('cylinder', 'band with a hole')
    const { check } = prepare(bytes)
    for (const changes of [{ linearDeflection: 0.003 }, { linearDeflection: 0.05, angularDeflection: 0.6 }]) {
        const result = check.compare(prepare(bytes, changes).sample)
        // Two polygons of one circle enclose different areas, so that the integrals differ although nothing is missing.
        assert.ok(result.gap > 1e-3, String(result.gap))
        assert.equal(result.endsAtWires, true)
        assert.equal(result.hasReversedWire, false)
    }
})

test('a hole in the wrong direction shows up as reversed wire', () => {
    const file = new GeneratedStepFaces()
    const patch = RevolvedPatch.straight(file, [2, 0], [2, 1])
    const wires = [patch.rectangle([0.4, 2.6], [0, 3]), patch.rectangle([1, 1.6], [1, 2])]
    file.face(file.add(`CYLINDRICAL_SURFACE('',${file.placement()},2.)`), wires)
    const { sample, check } = prepare(file.bytes())
    const result = check.compare(sample)
    assert.equal(result.endsAtWires, true)
    assert.equal(result.hasReversedWire, true)
})

test('the direction of the wires selects one side of a surface without a border', () => {
    for (const support of ['sphere', 'torus', 'revolved circle', 'spline sphere', 'spline torus']) {
        const { sample, check } = prepare(WireCombinations.build(support, 'surface with a hole').bytes)
        assert.equal(check.compare(sample).endsAtWires, true, support)
        // The patch in the hole has the same border as the rest of the surface.
        const [us, vs] = [[0.8, 1.5], support.endsWith('sphere') ? [-0.16, 0.38] : [-0.07, 0.56]]
        const file = new GeneratedStepFaces()
        const patch = support.endsWith('sphere') ? RevolvedPatch.circular(file, 0, 3) : RevolvedPatch.circular(file, 5, 1.2)
        const surface = support.endsWith('sphere')
            ? `SPHERICAL_SURFACE('',${file.placement()},3.)`
            : `TOROIDAL_SURFACE('',${file.placement()},5.,1.2)`
        file.face(file.add(surface), [patch.rectangle(us, vs)])
        const { sample: inside } = prepare(file.bytes())
        assert.equal(check.compare(inside).endsAtWires, false, support)
        assert.equal(check.compare(turn(inside)).endsAtWires, false, support)
    }
})

test('a surface that continues without limit always has a border', () => {
    const unlimited = new Set()
    for (const support of new Set(WireCombinations.list().map(([name]) => name))) {
        const [{ surface }] = transferFaces(WireCombinations.build(support, 'patch').bytes, parameters)
        for (const tolerance of [1e-9, 1e-5, 1e-2]) {
            const { isClosed, limits } = new SurfaceChart(surface, tolerance)
            if (SurfaceChart.isUnlimited(surface)) {
                unlimited.add(support)
                assert.equal(isClosed, false, support)
                assert.ok(limits.includes(null), support)
            }
        }
    }
    // The importer describes a line around an axis that it meets at an angle as a cone.
    const extruded = ['extruded circle', 'extruded spline', 'extruded unmarked spline']
    assert.deepEqual([...unlimited], ['cylinder', 'cone', 'revolved line', ...extruded])
    const plane = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    assert.equal(SurfaceChart.isUnlimited(plane), true)
    assert.equal(new SurfaceChart(plane, 1e-5).isClosed, false)
    // A line that turns around an axis has limits only after the chart has found its poles.
    const basisCurve = { type: 'line', origin: [2, 0, 0], direction: [0.4, 0, 1] }
    assert.equal(SurfaceChart.isUnlimited({ type: 'surface_of_revolution', basisCurve }), false)
})

test('two rings of equal size still tell the outside of a torus from its inside', () => {
    const outside = prepare(groove([-0.7, 0.7]))
    const inside = prepare(groove([0.7, 2 * Math.PI - 0.7]))
    assert.equal(outside.check.compare(outside.sample).endsAtWires, true)
    assert.equal(inside.check.compare(inside.sample).endsAtWires, true)
    assert.equal(outside.check.compare(inside.sample).endsAtWires, false)
    assert.equal(inside.check.compare(outside.sample).endsAtWires, false)
})

test('a coarse mesh of a thin tube fits although some of its triangles run against the surface', () => {
    const file = new GeneratedStepFaces()
    const patch = RevolvedPatch.circular(file, 11, 0.1)
    const wires = [[patch.parallel(4.7, 0.4, 0.4 + 2 * Math.PI)], [patch.parallel(3.9, 2.3 + 2 * Math.PI, 2.3)]]
    file.face(file.add(`TOROIDAL_SURFACE('',${file.placement()},11.,0.1)`), wires)
    const [{ face, surface, settings }] = transferFaces(file.bytes(), { ...parameters, linearDeflection: 0.04 })
    const check = new BoundaryCheck(face, surface, settings)
    const steps = 8
    const { positions: rings } = GeneralFaceMesher.sample(face, surface, settings)
    assert.ok(rings.length > 0)
    // Both rings have few nodes at other angles, so that the chords between them cross the tube.
    const count = 36
    const node = (ring, index) => ring * count + (index % count)
    const positions = Array.from({ length: steps + 1 }, (unused, ring) =>
        Array.from({ length: count }, (value, index) =>
            patch.point((ring % 2 ? 0.4 : 2.3) + (2 * Math.PI * index) / count, 4.7 + ((2 * Math.PI - 0.8) * ring) / steps)
        )
    ).flat()
    const indices = Array.from({ length: steps }, (unused, ring) =>
        Array.from({ length: count }, (value, index) => [
            [node(ring, index), node(ring, index + 1), node(ring + 1, index)],
            [node(ring, index + 1), node(ring + 1, index + 1), node(ring + 1, index)]
        ])
    ).flat(3)
    assert.equal(check.compare({ positions, indices }).endsAtWires, true)
})

test('a face without edges has nothing to compare', () => {
    const [{ face, surface, settings }] = transferFaces(WireCombinations.build('sphere', 'patch').bytes, parameters)
    const check = new BoundaryCheck({ ...face, bounds: [] }, surface, settings)
    assert.deepEqual(check.compare({ positions: [], indices: [] }), { endsAtWires: true, hasReversedWire: false, gap: 0 })
})
