import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { CircleCellMap } from '../../../src/mesh/sampler/bspline/polygons/circle-cell-map.mjs'
import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('packed rectangles retain spatial grid row order, including negative and widely separated coordinates', () => {
    const cells = new CircleCellMap(-4, 2 ** 25 - 5, -2, 2 ** 20 - 3)
    const row = 2 ** 17 - 2
    assert.ok(cells.appendRange(-4, -3, -2, -2, 9))
    assert.ok(cells.appendRange(-4, -3, row, row + 1, 21))
    const shared = cells.getAt(-3, row)
    assert.ok(cells.appendRange(-3, -2, row, row, 48))
    assert.equal(cells.getAt(-3, row), shared)
    assert.deepEqual([...cells], [
        ['-4,-2', [9]],
        ['-3,-2', [9]],
        [`-4,${row}`, [21]],
        [`-3,${row}`, [21, 48]],
        [`-4,${row + 1}`, [21]],
        [`-3,${row + 1}`, [21]],
        [`-2,${row}`, [48]]
    ])
    assert.equal(cells.appendRange(-4, -2, -3, -2, 66), false)
    assert.equal(cells.appendRange(-3, -2, row, row + 0.5, 68), false)
    assert.deepEqual(cells.getAt(-4, -2), [9])
    assert.deepEqual(shared, [21, 48])
    const wide = new CircleCellMap(0, 2 ** 28, 0, 2 ** 28)
    assert.equal(wide.appendRange(0, 1, 0, 1, 3), false)
    assert.equal(wide.size, 0)
})

test('circle lists preserve cell hits, per-cell purge history and clone isolation across rebindings', async () => {
    const referenceModule = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(referenceModule)()
    const points = [
        [-4, -2],
        [4, -2],
        [0, 4],
        [0, -2],
        [1, 1]
    ]
    const triples = [
        [0, 1, 2],
        [0, 3, 4],
        [3, 1, 4]
    ]
    const circles = triples.map((nodes) => reference.TraceDelaunayCircumcircle(nodes.map((i) => points[i])))
    assert.ok(circles.every((circle) => circle.success))
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points, [6, 4])
    const exposed = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points, [6, 4])
    const observed = exposed.cells
    for (const target of [selector, exposed]) {
        for (let id = 1; id <= 129; id++) {
            assert.ok(target.bindNodeValues(id, ...triples[id % triples.length]))
        }
        for (let id = 1; id <= 129; id += 2) {
            target.deleteTriangle(id)
        }
    }

    for (const point of [[-2, -1], [1, 1], [2, -1]]) {
        const expected = []
        for (let id = 128; id > 0; id -= 2) {
            const circle = circles[id % triples.length]
            const du = point[0] - circle.center[0]
            const dv = point[1] - circle.center[1]
            // The containment test subtracts the squared circumradius before comparing with the squared parameter tolerance.
            if (du * du + dv * dv - circle.radiusSquared <= 1e-18) {
                expected.push(id)
            }
        }
        assert.deepEqual(selector.selectTriangleIds(point), expected)
        assert.deepEqual(exposed.selectTriangleIds(point), expected)
    }

    for (const target of [selector, exposed]) {
        assert.ok(target.bindNodeValues(3, ...triples[0]))
    }
    const clone = selector.clone()
    const referenceClone = exposed.clone()
    clone.deleteTriangle(6)
    referenceClone.deleteTriangle(6)
    for (const point of [[-2, -1], [0, 3]]) {
        assert.deepEqual(clone.selectTriangleIds(point), referenceClone.selectTriangleIds(point))
        assert.deepEqual(selector.selectTriangleIds(point), exposed.selectTriangleIds(point))
    }
    assert.deepEqual([...clone.cells], [...referenceClone.cells])
    assert.deepEqual([...selector.cells], [...observed])
})
