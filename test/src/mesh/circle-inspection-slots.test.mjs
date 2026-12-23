import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'
import { DelaunayTriangles } from '../../../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'
import { computedCellIndex } from '../../../src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs'

// The generated nodes span [0, 10] on both axes and exceed 100, so circumcircle index initialization uses five cells per axis
// over the box enlarged by 1e-9, exactly as buildCircleSelectionContext derives it.
const NODE_COUNT = 140
const CELL_SIZE = (10 + 1e-9 - (0 - 1e-9)) / 5

/**
 * Creates a deterministic generator so every run inspects the same circles.
 * @param {number} seed Unsigned 32-bit start state.
 * @returns {() => number} Generator of uniform numbers in [0, 1).
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let mixed = Math.imul(state ^ (state >>> 15), state | 1)
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * Builds nodes whose bounding box is exactly [0, 10] x [0, 10].
 * @param {() => number} random Uniform generator.
 * @returns {number[][]} UV nodes; the first two pin the box corners.
 */
function createNodes(random) {
    const nodes = [
        [0, 0],
        [10, 10]
    ]
    while (nodes.length < NODE_COUNT) {
        nodes.push([random() * 10, random() * 10])
    }
    return nodes
}

/**
 * Returns the public cell key the selector inspects for one point.
 * @param {number[]} point Query point in node space.
 * @returns {string} Canonical `u,v` cell key.
 */
function cellKey(point) {
    return `${computedCellIndex(point[0], CELL_SIZE)},${computedCellIndex(point[1], CELL_SIZE)}`
}

/** Reference circle store: the last accepted circle of every element ID with its deletion state. */
class ReferenceCircles {
    /** @type {Map<number, {center: number[], radius: number, radiusSquared: number}>} */
    #circles = new Map()

    /**
     * Records circle construction for one element; a rejected triple keeps the earlier binding.
     * @param {number} id Element ID.
     * @param {number[]} first First node.
     * @param {number[]} second Second node.
     * @param {number[]} third Third node.
     * @returns {boolean} Whether the circle exists.
     */
    bind(id, first, second, third) {
        const circle = DelaunayTriangles.describeCircumcircle2D(first, second, third)
        if (!circle) {
            return false
        }
        this.#circles.set(id, circle)
        return true
    }

    /**
     * Marks a live circle deleted, as circumcircle removal stores a negative radius.
     * @param {number} id Element ID.
     * @returns {void}
     */
    delete(id) {
        const circle = this.#circles.get(id)
        if (circle && circle.radius > 0) {
            circle.radius = -1
        }
    }

    /**
     * Copies the store for a forked selector.
     * @returns {ReferenceCircles} Independent reference store.
     */
    clone() {
        const copy = new ReferenceCircles()
        for (const [id, circle] of this.#circles) {
            copy.#circles.set(id, { ...circle, center: circle.center.slice() })
        }
        return copy
    }

    /**
     * Inspects one cell list newest first with the optional-read form of the dead-slot test.
     * @param {number[]} cellIds Cell list before the inspection, oldest first.
     * @param {number[]} point Query point.
     * @returns {{selected: number[], retained: number[]}} Shot circles newest first and the purged list oldest first.
     */
    inspect(cellIds, point) {
        const selected = []
        const retained = []
        for (let index = cellIds.length - 1; index >= 0; index -= 1) {
            const id = cellIds[index]
            const circle = this.#circles.get(id)
            const radius = circle?.radius ?? 0
            if (!circle || radius === 0 || radius < 0) {
                continue
            }
            retained.unshift(id)
            const distanceSquared = (point[0] - circle.center[0]) ** 2 + (point[1] - circle.center[1]) ** 2
            const tolerance = DelaunayTriangles.resolveCircleSelectionTolerance(distanceSquared, circle.radiusSquared)
            if (distanceSquared - circle.radiusSquared <= tolerance) {
                selected.push(id)
            }
        }
        return { selected, retained }
    }
}

/**
 * Inspects one point and compares the shot circles and the purged cell list with the reference store.
 * @param {{cells: Map<string, number[]>, selectTriangleIds: (point: number[]) => number[]}} selector Selector under test.
 * @param {ReferenceCircles} reference Reference store in the same state.
 * @param {number[]} point Query point.
 * @returns {number[]} Selected IDs.
 */
function assertInspection(selector, reference, point) {
    const key = cellKey(point)
    const before = selector.cells.get(key)?.slice() ?? []
    const expected = reference.inspect(before, point)
    const selected = selector.selectTriangleIds(point)
    assert.deepEqual(selected, expected.selected, `shot circles of cell ${key}`)
    assert.deepEqual(selector.cells.get(key) ?? [], expected.retained, `purged list of cell ${key}`)
    return selected
}

test('inspection of unpublished circles matches the reference store through deletions, rebinds and foreign cell entries', () => {
    const random = createRandom(0x51ab3)
    const nodes = createNodes(random)
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(nodes, nodes)
    const reference = new ReferenceCircles()
    const bound = []
    let selectedTotal = 0
    let purgedSeen = false
    for (let id = 1; id <= 300; id += 1) {
        const a = Math.floor(random() * NODE_COUNT)
        const b = Math.floor(random() * NODE_COUNT)
        // Every ninth triple repeats a node, which circle construction rejects.
        const c = id % 9 === 0 ? a : Math.floor(random() * NODE_COUNT)
        const accepted = reference.bind(id, nodes[a], nodes[b], nodes[c])
        assert.equal(selector.bindNodeValues(id, a, b, c), accepted)
        if (accepted) {
            bound.push(id)
        }
        if (id % 4 === 0) {
            const deleted = bound[Math.floor(random() * bound.length)]
            selector.deleteTriangle(deleted)
            reference.delete(deleted)
        }
        if (id % 7 === 0) {
            // Rebinding a possibly deleted element adds a second entry for the same ID to its cells.
            const rebound = bound[Math.floor(random() * bound.length)]
            const d = Math.floor(random() * NODE_COUNT)
            const e = Math.floor(random() * NODE_COUNT)
            const f = Math.floor(random() * NODE_COUNT)
            assert.equal(selector.bindNodeValues(rebound, d, e, f), reference.bind(rebound, nodes[d], nodes[e], nodes[f]))
        }
        if (id % 5 === 0) {
            const point = id % 10 === 0 ? nodes[Math.floor(random() * NODE_COUNT)] : [random() * 10, random() * 10]
            const key = cellKey(point)
            const before = selector.cells.get(key)?.length ?? 0
            selectedTotal += assertInspection(selector, reference, point).length
            purgedSeen ||= (selector.cells.get(key)?.length ?? 0) < before
        }
    }
    assert.ok(selectedTotal > 50, 'the scenario selects shot circles')
    assert.ok(purgedSeen, 'the scenario purges deleted circles')

    // A slot never bound inside an allocated block and an ID whose block does not exist are dead entries.
    const point = [5, 5]
    const list = selector.cells.get(cellKey(point))
    assert.ok(list.length > 0)
    list.push(310, 1000000)
    list.unshift(311, 2000000)
    assertInspection(selector, reference, point)
    assert.ok(!selector.cells.get(cellKey(point)).some((id) => id >= 310))
})

test('inspection handles an empty cell, a point outside the face range and a single circle', () => {
    const nodes = [
        [0, 0],
        [10, 10],
        [0.5, 0.25],
        [1.5, 0.25],
        [1, 1.25]
    ]
    // Five nodes use two cells per axis; the single circle stays inside the lower-left cell.
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(nodes, nodes)
    assert.deepEqual(selector.selectTriangleIds([9, 9]), [])
    assert.equal(selector.bindNodeValues(1, 2, 3, 4), true)
    assert.deepEqual([...selector.cells.keys()], ['0,0'])
    assert.deepEqual(selector.selectTriangleIds([1, 0.5]), [1])
    assert.deepEqual(selector.selectTriangleIds([4, 4]), [])
    assert.deepEqual(selector.selectTriangleIds([9, 9]), [])
    assert.deepEqual(selector.selectTriangleIds([-50, 1e6]), [])
    const first = selector.selectTriangleIds([1, 0.5])
    const second = selector.selectTriangleIds([1, 0.5])
    assert.notEqual(first, second, 'every inspection returns a list owned by its caller')
    first.length = 0
    assert.deepEqual(second, [1])
    selector.deleteTriangle(1)
    assert.deepEqual(selector.selectTriangleIds([1, 0.5]), [])
    assert.deepEqual(selector.cells.get('0,0'), [])
})

test('a circle with a NaN radius is neither dead nor selected and survives the purge', () => {
    const nodes = [
        [0, 0],
        [10, 10],
        [NaN, NaN],
        [1, 1],
        [2, 5]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(nodes, nodes)
    // No comparison rejects a NaN triple, so circle construction stores NaN coefficients in the non-finite cell.
    assert.equal(selector.bindNodeValues(1, 2, 3, 4), true)
    assert.equal(selector.bindNodeValues(2, 2, 4, 3), true)
    const key = cellKey([NaN, NaN])
    assert.deepEqual(selector.cells.get(key), [1, 2])
    selector.deleteTriangle(2)
    assert.deepEqual(selector.selectTriangleIds([NaN, NaN]), [])
    // Deletion requires a positive radius, so both NaN circles stay live entries of their cell.
    assert.deepEqual(selector.cells.get(key), [1, 2])
    assert.ok(Number.isNaN(selector.circles.get(1).radius))
    assert.deepEqual(selector.selectTriangleIds([NaN, NaN]), [])
    assert.deepEqual(selector.cells.get(key), [1, 2])
})

test('forked selectors purge their own copy of a shared cell list', () => {
    const random = createRandom(0x9e11)
    const nodes = createNodes(random)
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(nodes, nodes)
    const reference = new ReferenceCircles()
    for (let id = 1; id <= 200; id += 1) {
        const a = Math.floor(random() * NODE_COUNT)
        const b = Math.floor(random() * NODE_COUNT)
        const c = Math.floor(random() * NODE_COUNT)
        assert.equal(selector.bindNodeValues(id, a, b, c), reference.bind(id, nodes[a], nodes[b], nodes[c]))
    }
    const fork = selector.clone()
    const forkReference = reference.clone()
    for (let id = 1; id <= 200; id += 1) {
        if (id % 3 === 0) {
            fork.deleteTriangle(id)
            forkReference.delete(id)
        } else if (id % 3 === 1) {
            selector.deleteTriangle(id)
            reference.delete(id)
        }
    }
    for (let step = 0; step < 40; step += 1) {
        const point = [random() * 10, random() * 10]
        const key = cellKey(point)
        const shared = selector.cells.get(key)
        const sharedBefore = shared?.slice()
        assertInspection(fork, forkReference, point)
        assert.deepEqual(selector.cells.get(key), sharedBefore, 'the fork leaves the original list untouched')
        assertInspection(selector, reference, point)
        assertInspection(fork, forkReference, point)
    }
    // Circles bound after the fork exist on one side only.
    assert.equal(selector.bindNodeValues(201, 0, 1, 2), reference.bind(201, nodes[0], nodes[1], nodes[2]))
    assert.equal(fork.bindNodeValues(202, 1, 0, 3), forkReference.bind(202, nodes[1], nodes[0], nodes[3]))
    for (const point of [nodes[0], nodes[1], [5, 5], [2.5, 7.5]]) {
        assertInspection(selector, reference, point)
        assertInspection(fork, forkReference, point)
    }
})
