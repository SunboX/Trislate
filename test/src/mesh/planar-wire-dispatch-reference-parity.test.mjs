import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const load = createRequire(import.meta.url)
const settings = [null, { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.004, angularDeflection: 0.3 }]

/**
 * Compares complete public results with the shipped reference build.
 * @param {Uint8Array} bytes STEP bytes.
 * @param {string} label Failure label.
 * @returns {Promise<object>} Result with default parameters.
 */
async function assertReferenceResult(bytes, label) {
    const reference = await load(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    let first = null
    for (const parameters of settings) {
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(actual.success, true, label)
        assert.deepStrictEqual(actual, reference.ReadStepFile(bytes, parameters), `${label} ${JSON.stringify(parameters)}`)
        first ??= actual
    }
    return first
}

/**
 * Builds a closed polygonal wire.
 * @param {GeneratedStepFaces} step Target file.
 * @param {number[][]} corners Counterclockwise corners.
 * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge[]} Wire.
 */
function polygon(step, corners) {
    return corners.map((corner, index) => step.line(corner, corners[(index + 1) % corners.length]))
}

/**
 * Builds a circle from equal arcs.
 * @param {GeneratedStepFaces} step Target file.
 * @param {number[]} center Circle center.
 * @param {number} radius Circle radius.
 * @param {number} count Number of arcs.
 * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge[]} Wire.
 */
function circle(step, center, radius, count) {
    /**
     * Locates one arc end.
     * @param {number} index Arc index.
     * @returns {number[]} Point on the circle.
     */
    const at = (index) => {
        const angle = ((index % count) * 2 * Math.PI) / count
        return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle), center[2]]
    }
    return Array.from({ length: count }, (_, index) => step.arc(center, radius, at(index), at(index + 1)))
}

/**
 * Builds a wire of alternating outer and inner arcs joined by lines.
 * @param {GeneratedStepFaces} step Target file.
 * @param {number[]} radii Outer and inner radius.
 * @param {number} count Number of teeth.
 * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge[]} Wire.
 */
function toothed(step, radii, count) {
    /**
     * Locates one tooth corner.
     * @param {number} radius Corner radius.
     * @param {number} position Position in tooth pitches.
     * @returns {number[]} Corner.
     */
    const at = (radius, position) => {
        const angle = ((position % count) * 2 * Math.PI) / count
        return [radius * Math.cos(angle), radius * Math.sin(angle), 0]
    }
    return Array.from({ length: count }, (_, index) => {
        const corners = [at(radii[0], index), at(radii[0], index + 0.5), at(radii[1], index + 0.55), at(radii[1], index + 0.95)]
        return [
            step.arc([0, 0, 0], radii[0], corners[0], corners[1]),
            step.line(corners[1], corners[2]),
            step.arc([0, 0, 0], radii[1], corners[2], corners[3]),
            step.line(corners[3], at(radii[0], index + 1))
        ]
    }).flat()
}

/**
 * Builds a wire with two lines, an arc and a cubic spline.
 * @param {GeneratedStepFaces} step Target file.
 * @param {number} size Half width.
 * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge[]} Wire.
 */
function mixed(step, size) {
    const corners = [
        [-size, -size, 0],
        [size, -size, 0],
        [size, size, 0],
        [-size, size, 0]
    ]
    const poles = [corners[2], [size / 2, 1.4 * size, 0], [0, 0.7 * size, 0], [-size / 2, 1.3 * size, 0], corners[3]]
    return [
        step.line(corners[0], corners[1]),
        step.arc([0, 0, 0], Math.SQRT2 * size, corners[1], corners[2]),
        step.edge(step.cubic(poles), corners[2], corners[3]),
        step.line(corners[3], corners[0])
    ]
}

test('planar faces mesh every combination of outer and inner wires like the reference boundary algorithm', async () => {
    const square = [
        [-10, -10, 0],
        [10, -10, 0],
        [10, 10, 0],
        [-10, 10, 0]
    ]
    const outers = [
        (step) => polygon(step, square),
        (step) => circle(step, [0, 0, 0], 10, 1),
        (step) => circle(step, [0, 0, 0], 10, 7),
        (step) => circle(step, [0, 0, 0], 10, 34),
        (step) => toothed(step, [12, 10], 6),
        (step) => toothed(step, [9.5, 11], 9),
        (step) => mixed(step, 9)
    ]
    const holes = [
        () => [],
        (step) => [circle(step, [0.5, 0.3, 0], 4, 1)],
        (step) => [circle(step, [0, 0, 0], 4, 2)],
        (step) => [mixed(step, 3)],
        (step) => [
            circle(step, [-4, -3, 0], 1.5, 2),
            mixed(step, 1.4),
            polygon(step, [
                [2, 3, 0],
                [5, 3, 0],
                [4, 5, 0]
            ])
        ]
    ]
    for (const [outerIndex, outer] of outers.entries()) {
        for (const [holeIndex, hole] of holes.entries()) {
            const step = new GeneratedStepFaces()
            step.face(step.plane(), [outer(step), ...hole(step).map(GeneratedStepFaces.reverse)])
            const result = await assertReferenceResult(step.bytes(), `outer ${outerIndex}, holes ${holeIndex}`)
            assert.ok(result.meshes[0].index.array.length > 0)
        }
    }
})

test('a circle perpendicular to its plane encloses no planar material', async () => {
    for (const radius of [2, 5.5]) {
        const step = new GeneratedStepFaces()
        const start = [radius, 0, 0]
        step.face(step.plane(), [[step.arc([0, 0, 0], radius, start, start, { axis: [0, 1, 0] })]])
        const result = await assertReferenceResult(step.bytes(), `radius ${radius}`)
        assert.equal(
            result.meshes.reduce((sum, mesh) => sum + mesh.index.array.length, 0),
            0
        )
    }
})

test('a poly loop skips a point entity that directly repeats its predecessor', async () => {
    const corners = [
        [0, 0, 0],
        [4, 0, 0],
        [5, 3, 0],
        [2, 4, 0],
        [-1, 2, 0]
    ]
    for (const order of [
        [0, 1, 2, 3, 4],
        [0, 1, 1, 2, 3, 4],
        [0, 0, 0, 1, 2, 3, 3, 4],
        [0, 1, 2, 3, 4, 4]
    ]) {
        const step = new GeneratedStepFaces()
        step.polyLoopFace(corners, order)
        const result = await assertReferenceResult(step.bytes(), order.join())
        assert.equal(result.meshes[0].index.array.length, 9)
    }
})

test('a hole that nearly touches a straight edge adds no node to the neighboring swept face', async () => {
    for (const [radius, position, gap, depth] of [
        [6, 0.35, 2e-7, 2],
        [6, 0.5, 1e-6, 7],
        [3.3, 0.62, 2e-7, 4]
    ]) {
        const step = new GeneratedStepFaces()
        const corners = [
            [-10, -10, 0],
            [10, -10, 0],
            [10, 10, 0],
            [-10, 10, 0]
        ]
        const outer = polygon(step, corners)
        const center = [-10 + 20 * position, -10 + radius + gap, 0]
        step.face(step.plane(), [outer, GeneratedStepFaces.reverse(circle(step, center, radius, 1))])
        /**
         * Writes the swept profile at one end of the shared edge.
         * @param {number} x Position along the shared edge.
         * @returns {string} Spline reference.
         */
        const profile = (x) =>
            step.cubic([
                [x, -10, 0],
                [x, -10 - depth / 2, 0],
                [x, -10 - depth, -depth / 3],
                [x, -10 - depth, -depth]
            ])
        const low = [
            [-10, -10 - depth, -depth],
            [10, -10 - depth, -depth]
        ]
        const vector = step.add(`VECTOR('',${step.direction([1, 0, 0])},1.)`)
        const surface = step.add(`SURFACE_OF_LINEAR_EXTRUSION('',${profile(-10)},${vector})`)
        step.face(surface, [
            [
                [outer[0][0], false],
                step.edge(profile(-10), corners[0], low[0]),
                step.line(low[0], low[1]),
                GeneratedStepFaces.reverse([step.edge(profile(10), corners[1], low[1])])[0]
            ]
        ])
        await assertReferenceResult(step.bytes(), `radius ${radius}, gap ${gap}`)
    }
})
