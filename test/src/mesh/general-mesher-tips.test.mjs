import assert from 'node:assert/strict'
import test from 'node:test'
import { GeneralFaceMesher, RegionMesh } from '../../../src/mesh/sampler/general/face-mesher.mjs'
import { SurfaceChart } from '../../../src/mesh/sampler/general/surface-chart.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'

const TAU = 2 * Math.PI
const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
const frame = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }

/**
 * Writes a sector of a turned line between its tip and a ring.
 * @param {object} [options={}] Shape.
 * @param {number} [options.offset=0] Distance between the axis and the corner in the tip.
 * @param {number} [options.sweep=1.5] Angle of the sector.
 * @returns {{face: object, surface: object, settings: object, tip: number[]}} Transferred face and the place of its corner.
 */
function transferSector({ offset = 0, sweep = 1.5 } = {}) {
    const file = new GeneratedStepFaces()
    const tip = [offset, 0, 2]
    const [start, end] = [0.4, 0.4 + sweep].map((angle) => [2 * Math.cos(angle), 2 * Math.sin(angle), 0])
    const axis = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, 1])})`)
    const profile = file.add(
        `LINE('',${file.point([2, 0, 0])},${file.add(`VECTOR('',${file.direction([-Math.SQRT1_2, 0, Math.SQRT1_2])},1.)`)})`
    )
    file.face(file.add(`SURFACE_OF_REVOLUTION('',${profile},${axis})`), [
        [file.arc([0, 0, 0], 2, start, end), file.line(end, tip), file.line(tip, start)]
    ])
    return { ...transferFaces(file.bytes(), parameters)[0], tip }
}

test('the normal in a tip is that of the side on which the face lies', () => {
    // Behind the axis, the cone goes on with the other normal.
    const basisCurve = { type: 'line', origin: [-1, 0, 0], direction: [Math.SQRT1_2, 0, Math.SQRT1_2] }
    const chart = new SurfaceChart({ type: 'surface_of_revolution', ...frame, basisCurve }, 1e-6)
    const tip = Math.SQRT2
    for (const side of [-1, 1]) {
        for (const angle of [0.3, 2, 5]) {
            chart.enter([
                [angle - 0.2, tip],
                [angle + 0.2, tip + side],
                [angle - 0.2, tip + 2 * side]
            ])
            const [inTip, beside] = [0, 0.5 * side].map((step) => chart.evaluate([angle, tip + step]).normal)
            const product = inTip.reduce((sum, value, axis) => sum + value * beside[axis], 0)
            assert.ok(product > 0.999, `${inTip} instead of ${beside}`)
        }
    }
})

test('a face ends in the corner of its wire, also when this corner lies beside the tip', () => {
    for (const offset of [0, 1e-8, 1e-6]) {
        const { face, surface, settings, tip } = transferSector({ offset })
        const sample = GeneralFaceMesher.sample(face, surface, settings)
        const { area, folded } = MeshMeasures.ofSample(sample)
        const expected = Math.SQRT2 * 2 * 1.5
        assert.ok(Math.abs(area - expected) < 0.01 * expected, `${area} instead of ${expected}`)
        assert.equal(folded, 0)
        const corners = sample.positions.filter((position) => Math.hypot(...position.map((value, axis) => value - tip[axis])) < 1e-5)
        assert.ok(corners.length > 0)
        for (const corner of corners) {
            // The neighbors have the same three numbers. Any other ones would leave a gap.
            assert.deepEqual([...corner], tip)
        }
    }
})

test('a mesh that nobody compared with the surface gives way to a better one', () => {
    const { face, surface, settings } = transferSector({ sweep: 2.8 })
    const correct = GeneralFaceMesher.sample(face, surface, settings)
    assert.equal(GeneralFaceMesher.complete(face, surface, settings, correct), correct)
    const replaced = GeneralFaceMesher.complete(face, surface, settings, { ...correct, isUnrefined: true })
    assert.notEqual(replaced.isUnrefined, true)
    assert.deepEqual(replaced.indices, correct.indices)

    // Without its last edge, the face has no region, and the only mesh stays.
    const open = { ...face, bounds: [{ ...face.bounds[0], edges: face.bounds[0].edges.slice(0, 2) }] }
    const unrefined = { ...correct, isUnrefined: true }
    assert.equal(GeneralFaceMesher.complete(open, surface, settings, unrefined), unrefined)
})

test('the division ends beside a wire whose node has the parameters of another place', () => {
    const chart = new SurfaceChart({ type: 'cylinder', ...frame, radius: 1 }, 1e-5)
    const [width, height, count] = [1.9, 1, 12]
    const corners = [
        [0, 0],
        [width, 0],
        [width, height],
        [0, height]
    ]
    const uvs = corners.flatMap((from, side) => {
        const to = corners[(side + 1) % 4]
        return Array.from({ length: count }, (unused, index) => from.map((value, axis) => value + ((to[axis] - value) * index) / count))
    })
    let regions = 0
    for (let place = 0; place < uvs.length; place += 1) {
        for (const shift of [
            [1.9, 0.6],
            [-1.6, 0.1],
            [0.7, -0.3]
        ]) {
            const outer = uvs.map((uv, index) => ({
                uv: index === place ? uv.map((value, axis) => value + shift[axis]) : uv,
                position: chart.evaluate(uv).position
            }))
            const mesh = new RegionMesh({ outer, holes: [] }, chart, { deflection: 0.02, drift: Infinity, angle: 0.2, minimumSize: 0.002 })
            if (mesh.isSimple) {
                regions += 1
                mesh.refine()
                assert.ok(mesh.nodes.length < 1000, `${mesh.nodes.length} nodes with a shift of ${shift} at ${place}`)
            }
        }
    }
    // The other shifts let the wire cross itself.
    assert.ok(regions > 20, String(regions))
})

test('a way around a closed surface has the length of its circle, although it ends where it starts', () => {
    const chart = new SurfaceChart({ type: 'cylinder', ...frame, radius: 1 }, 1e-5)
    // Only the seam has nodes. The chord between its two sides has the length zero.
    const outer = [
        [0, 0],
        [TAU, 0],
        [TAU, 1],
        [0, 1]
    ].map((uv) => ({ uv, position: chart.evaluate(uv).position }))
    const mesh = new RegionMesh({ outer, holes: [] }, chart, { deflection: 0.02, drift: Infinity, angle: 0.2, minimumSize: 0.002 })
    mesh.refine()
    assert.ok(mesh.nodes.length > 10 && mesh.nodes.length < 1000, String(mesh.nodes.length))
})
