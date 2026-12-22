import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { createPolygonClassifier } from '../../../src/brep/topology/faces/polygon-classifier.mjs'
import { createMeshClassifier } from '../../../src/mesh/sampler/triangulation/mesh-classifier.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)()

for (const variant of [
    { scale: [1, 1], offset: [0, 0], reverse: false },
    { scale: [19.3, 0.07], offset: [8.1, -3.7], reverse: false },
    { scale: [0.0031, 731], offset: [-41.7, 137.9], reverse: true }
]) {
    test(`mesh classifier preserves reference normalized tolerance corners ${JSON.stringify(variant)}`, async () => {
        /** Places synthetic points without coupling their topology to a bundled model. */
        const place = (point) => point.map((value, axis) => value * variant.scale[axis] + variant.offset[axis])
        const outer = [
            [0, 0],
            [0.4, -0.00003],
            [1, 0],
            [1, 1],
            [0, 1]
        ]
        const hole = [
            [0.3, 0.3],
            [0.3, 0.7],
            [0.7, 0.7],
            [0.7, 0.3]
        ]
        const wires = [outer, hole].map((wire) => (variant.reverse ? wire.toReversed() : wire).map(place))
        const tolerance = variant.scale.map((value) => value * 1e-7)
        const rangeU = [variant.offset[0], variant.offset[0] + variant.scale[0]]
        const rangeV = [variant.offset[1], variant.offset[1] + variant.scale[1]]
        const queries = [
            [0.2, 0.2],
            [0.5, 0.5],
            [-0.1, 0.5],
            [1e-8, 1e-6],
            [1e-6, 1e-6],
            [0.3, 0.5],
            [0.29999995, 0.5],
            [0.2999998, 0.5]
        ]
        for (let row = -1; row <= 11; row += 1) {
            for (let column = -1; column <= 11; column += 1) queries.push([column / 10, row / 10])
        }
        const placedQueries = queries.map(place)
        const reference = await referencePromise
        assert.equal(typeof reference.TraceMeshClassifier, 'function', 'Requires the repository diagnostic WASM build')
        const expected = reference.TraceMeshClassifier({ wires, tolerance, rangeU, rangeV, queries: placedQueries })
        assert.equal(expected.success, true)
        const classify = createMeshClassifier(wires, tolerance, rangeU, rangeV)
        assert.deepEqual(placedQueries.map(classify), expected.states)
    })
}

test('retained polygon preserves the reference inside, outside and uncertain states after its inputs change', async () => {
    const reference = await referencePromise
    const wire = [[1, -7], [18, -5], [15, 12], [9, 1], [2, 11]]
    const rangeU = [1, 18]
    const rangeV = [-7, 12]
    const tolerance = [1e-7, 3e-8]
    const queries = [
        ...wire.map((vertex) => vertex.slice()),
        ...wire.map(([x, y], i) => [(x + wire[(i + 1) % wire.length][0]) / 2, (y + wire[(i + 1) % wire.length][1]) / 2]),
        [7, 2], [12, 8], [3, 14], [16.5 + tolerance[0] / 2, 3.5], [16.5 + tolerance[0] * 4, 3.5]
    ]
    const input = { rangeU, rangeV, tolerance, queries }
    const forward = reference.TraceMeshClassifier({ ...input, wires: [wire] })
    const reverse = reference.TraceMeshClassifier({ ...input, wires: [wire.toReversed()] })
    assert.ok(forward.success && reverse.success)
    // Reference meshing excludes uncertain points for either material orientation.
    const expected = forward.states.map((state, i) => (state === 0 ? 1 : reverse.states[i] === 0 ? -1 : 0))
    assert.equal(new Set(expected).size, 3)
    const classify = createPolygonClassifier(wire, tolerance, rangeU, rangeV)
    for (const vertex of wire) vertex.fill(0)
    for (const limits of [tolerance, rangeU, rangeV]) limits.fill(0)
    assert.deepEqual(queries.map(classify), expected)
})

test('long sampled wires preserve reference ray crossings and ON states along concave, repeated and vertical edges', async () => {
    const reference = await referencePromise
    for (const count of [31, 32, 33, 103, 317]) {
        const wire = Array.from({ length: count }, (_, i) => {
            const a = (2 * i * Math.PI) / count
            const r = 3 + Math.sin(5 * a)
            return [8.3 + 10 * r * Math.cos(a), -2 + 0.007 * r * Math.sin(a)]
        })
        // The closing arc spans a repeated endpoint and a vertical edge.
        wire.push(wire.at(-1).slice(), [wire[0][0], wire.at(-1)[1]])
        const tolerance = [7e-10, 0.000003]
        const queries = wire.flatMap(([x, y], i) => {
            const next = wire[(i + 1) % wire.length]
            const mid = [(x + next[0]) / 2, (y + next[1]) / 2]
            return [[x, y], mid, [mid[0], mid[1] + tolerance[1]], [mid[0] - tolerance[0], mid[1] - tolerance[1]]]
        })
        for (let i = 0; i < 120; i += 1) queries.push([8.3 + 42 * Math.sin(i * 2.9), -2 + 0.031 * Math.cos(i * 7.1)])
        const parameters = { rangeU: [-33, 49], rangeV: [-2.03, -1.97], tolerance, queries }
        const forward = reference.TraceMeshClassifier({ ...parameters, wires: [wire] })
        const reverse = reference.TraceMeshClassifier({ ...parameters, wires: [wire.toReversed()] })
        assert.ok(forward.success && reverse.success)
        const classify = createPolygonClassifier(wire, tolerance, parameters.rangeU, parameters.rangeV)
        assert.deepEqual(queries.map(classify), forward.states.map((state, i) => (state === 0 ? 1 : reverse.states[i] === 0 ? -1 : 0)))
    }
})

test('connected runs of alternating edges retain the reference ray parity at their shared end levels', async () => {
    const reference = await referencePromise
    const upper = Array.from({ length: 257 }, (_, i) => [i, i % 2 ? 3 : 1])
    const outline = [[0, 0], [256, 0], ...upper.toReversed()]
    const rangeU = [0, 256]
    const rangeV = [0, 3]
    for (const tolerance of [[0, 0], [2 ** -38, 0], [0, 2 ** -45], [2 ** -38, 2 ** -45]]) {
        const queries = []
        for (const x of [-0, 0.5, 31.5, 32, 64, 97.5, 128, 223.5, 255, 256]) {
            for (const y of [0, 1, 2, 3]) {
                queries.push([x, y], [x - tolerance[0], y + tolerance[1]], [x + tolerance[0], y - tolerance[1]])
            }
        }
        for (const ordered of [outline, outline.toReversed()]) {
            const wire = ordered.map((point) => point.slice())
            const expected = reference.TraceMeshClassifier({ wires: [wire], tolerance, rangeU, rangeV, queries })
            assert.ok(expected.success)
            const classify = createMeshClassifier([wire], tolerance, rangeU, rangeV)
            // The first in-bounds query may build a search index. Its vertices belong to the retained reference polygon.
            classify([-10, 0])
            for (const point of wire) point.fill(NaN)
            assert.deepEqual(queries.map(classify), expected.states)
        }
    }
})
