import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'
import { SphericalCircleProjection } from '../../../src/mesh/sampler/sphere/patches/boundaries/projected-circle-pcurves.mjs'
import { buildCircleSelector } from '../helpers/circle-selector.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createStorageCheck } from '../helpers/storage-check.mjs'

const hasFastProperties = createStorageCheck('properties')

const POINTS = [
    [0, 0],
    [2, 0],
    [0, 2],
    [2, 2]
]
const TRIANGLES = [
    { id: 1, nodes: [0, 1, 2] },
    { id: 2, nodes: [1, 3, 2] }
]

test('circle selectors share one shape and their public cell list stays an ordinary writable field', () => {
    const selector = buildCircleSelector(POINTS, TRIANGLES)
    const clone = selector.clone()
    assert.ok(hasFastProperties(selector))
    assert.ok(hasFastProperties(clone))
    assert.equal(selector.selectTriangleIds, clone.selectTriangleIds)
    const selected = selector.selectTriangleIds([1, 1])

    const cells = selector.cells
    assert.equal(selector.cells, cells)
    assert.deepEqual(Object.getOwnPropertyDescriptor(selector, 'cells'), {
        value: cells,
        writable: true,
        enumerable: true,
        configurable: true
    })
    const replacement = new Map()
    selector.cells = replacement
    assert.equal(selector.cells, replacement)
    clone.cells = replacement
    assert.equal(clone.cells, replacement)
    // Circumcircle lookup reads its own cell filter, never the published diagnostic field.
    assert.deepEqual(selector.selectTriangleIds([1, 1]), selected)
    assert.deepEqual(clone.selectTriangleIds([1, 1]), selected)
})

test('a frozen circle selector still publishes its cells and records', () => {
    const selector = Object.freeze(ReplayCircumcircleSelection.buildCircleSelectionContext(POINTS, POINTS))
    assert.equal(selector.bindNodeValues(1, 0, 1, 2), true)
    assert.equal(selector.cells, selector.cells)
    assert.ok([...selector.cells.values()].some((ids) => ids.includes(1)))
    assert.deepEqual([...selector.circles.keys()], [1])
})

test('spherical pcurve evaluators share one shape and expose the translated pcurve', () => {
    const line = { type: 'line', origin: [1, 2], direction: [1, 0] }
    const first = SphericalCircleProjection.createSphericalPcurveEvaluator(line)
    const second = SphericalCircleProjection.createSphericalPcurveEvaluator(line)
    assert.ok(hasFastProperties(first))
    assert.ok(hasFastProperties(second))
    assert.equal(first.surfacePcurve, line)
    assert.equal(Object.getOwnPropertyDescriptor(first, 'surfacePcurve').enumerable, false)

    first.translate([0, 0])
    assert.equal(first.surfacePcurve, line)
    first.translate([3, 0])
    assert.deepEqual(first.surfacePcurve.origin, [4, 2])
    assert.deepEqual(first(0.5).slice(0, 2), [4.5, 2])
    assert.deepEqual(first.evaluateRaw(0.5).slice(0, 2), [4.5, 2])
    assert.ok(hasFastProperties(first))
    assert.equal(second.surfacePcurve, line)
    assert.deepEqual(line.origin, [1, 2])
})
