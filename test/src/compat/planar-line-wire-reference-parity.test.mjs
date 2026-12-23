import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireClassifier } from '../../../src/brep/planar/wires/wire-explorer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

test('planar near-boundary wires retain reference split faces and complete mesh output', async () => {
    const reference = await referencePromise
    for (const angle of [0, 0.37, 1.23])
        for (const gap of [0, 1e-12, -1e-12, 5e-10, -5e-10, 1.1e-9, -1.1e-9, 1e-8, -1e-8, 1e-7, -1e-7, 1e-6]) {
            const c = Math.cos(angle),
                s = Math.sin(angle)
            const points = [
                [0, 0],
                [8, 0],
                [8, 7],
                [0, 7],
                [2, gap],
                [6, gap],
                [6, 4],
                [2, 4]
            ].map(([x, y]) => [x * c - y * s + 3.2, x * s + y * c - 4.7, 0])
            for (const reverseLineCurves of [false, true])
                for (const swap of [false, true]) {
                    const loops = swap
                        ? [
                              [4, 5, 6, 7],
                              [0, 1, 2, 3]
                          ]
                        : [
                              [0, 1, 2, 3],
                              [4, 5, 6, 7]
                          ]
                    const { bytes } = createPlanarWireFixture(points, loops, { reverseLineCurves })
                    const expected = reference.ReadStepFile(bytes, null)
                    assert.equal(expected.success, true)
                    assert.deepStrictEqual(
                        await ReadStepFile(bytes, null),
                        expected,
                        JSON.stringify({ angle, gap, reverseLineCurves, swap })
                    )
                }
        }
})

test('zero-span line-wire classifier uses reference face probing for on and outside states', () => {
    const xs = [-3, -1, 2, 4]
    const edges = xs.map((start, i) => {
        const end = xs[(i + 1) % xs.length],
            direction = Math.sign(end - start)
        const curve = { type: 'line', origin: [start, 0], direction: [direction, 0] }
        return { curve, curveType: 'line', range: [0, Math.abs(end - start)], reversed: false, value2d: (t) => [start + direction * t, 0] }
    })
    const classifier = createPlanarWireClassifier(edges)
    for (const point of [
        [-2.5, -1e-9],
        [-2.5, 1e-9]
    ])
        assert.equal(classifier.classify(point), 2)
    for (const point of [
        [-10, -1e-7],
        [-10, 1e-7]
    ])
        assert.equal(classifier.classify(point), 1)
})

test('standalone planar classifiers honor caller edits to sampled vertices and bounds', () => {
    const vertices = [[0, 0], [2, 0], [2, 2], [0, 2]]
    const edges = vertices.map((origin, index) => {
        const end = vertices[(index + 1) % vertices.length]
        const direction = end.map((value, axis) => (value - origin[axis]) / 2)
        const curve = { type: 'line', origin, direction }
        return { curve, curveType: 'line', range: [0, 2], reversed: false, value2d: (t) => origin.map((value, axis) => value + t * direction[axis]) }
    })
    const classifier = createPlanarWireClassifier(edges, { traversalEdges: edges })
    assert.equal(classifier.classify([1.5, 1]), 0)
    for (const point of classifier.points) point[0] *= 0.5
    assert.equal(classifier.classify([1.5, 1]), 1)
    assert.equal(classifier.classify([0.75, 1]), 0)
    classifier.max[0] = 0.5
    assert.equal(classifier.classify([0.75, 1]), 1)
})
