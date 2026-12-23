import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { computedCellIndex } from '../../../src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs'
import { IndexedLinkMap } from '../../../src/mesh/sampler/bspline/polygons/packed-tables.mjs'
import { DelaunayTriangles } from '../../../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'
import { ReplayStateExport } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'
import { buildCircleSelector } from '../helpers/circle-selector.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Suppresses unrelated reference diagnostics.
 * @returns {void}
 */
function silence() {}

/**
 * Builds a minimal oriented triangle with independently mutable links.
 * @param {number} id Reference element slot.
 * @param {number[]} [nodes=[0,1,2]] Oriented triangle node indices.
 * @returns {{triangles: Map<number, {edgeIds: number[], edgeOrientations: boolean[]}>, links: Map<number, {firstNode: number, lastNode: number}>}} Replay state.
 */
function triangleState(id, nodes = [0, 1, 2]) {
    return {
        triangles: new Map([[id, { edgeIds: [1, 2, 3], edgeOrientations: [true, true, true] }]]),
        links: new Map([
            [1, { firstNode: nodes[0], lastNode: nodes[1] }],
            [2, { firstNode: nodes[1], lastNode: nodes[2] }],
            [3, { firstNode: nodes[2], lastNode: nodes[0] }]
        ])
    }
}

test('circle inspection copies its reference point before lazy cell compaction', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print: silence, printErr: silence })
    const points = [],
        triangles = []
    for (const [id, x, y, r] of [
        [1, 1, 1, 0.75],
        [2, 1, 2, 1.5],
        [3, 1, 1, 0.5]
    ]) {
        const start = points.length
        points.push([x + r, y], [x, y + r], [x - r, y])
        triangles.push({ id, nodes: [start, start + 1, start + 2] })
    }
    const selector = buildCircleSelector(points, triangles)
    selector.deleteTriangle(3)
    const point = selector.cells.get('0,1')
    assert.deepEqual(point, [1, 2, 3])
    const referencePoint = point.slice(0, 2)
    const expected = []
    for (const triangle of triangles.toReversed().filter((t) => t.id !== 3)) {
        const circle = reference.TraceDelaunayCircumcircle(triangle.nodes.map((index) => points[index]))
        assert.equal(circle.success, true)
        const distance = (referencePoint[0] - circle.center[0]) ** 2 + (referencePoint[1] - circle.center[1]) ** 2
        assert.ok(Math.abs(distance - circle.radiusSquared) > 0.25, 'The reference examples stay away from the circle-selection tolerance')
        if (distance < circle.radiusSquared) {
            expected.push(triangle.id)
        }
    }
    assert.deepEqual(expected, [2])
    assert.deepEqual(selector.selectTriangleIds(point), expected)
})

test('private triangle vertex binding and public triplets retain independent circle snapshots', () => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2],
        [2, 2]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    assert.equal(selector.bindTriangleNodes.prototype, undefined)
    const state = triangleState(4)
    assert.equal(selector.bindTriangle(state, 4), true)
    state.links.get(1).firstNode = 3
    assert.deepEqual(selector.circles.get(4).nodes, [0, 1, 2])
    const publicNodes = [0, 1, 2]
    assert.equal(selector.bindTriangleNodes(5, publicNodes), true)
    publicNodes.fill(3)
    assert.deepEqual(selector.circles.get(5).nodes, [0, 1, 2])
    const clone = selector.clone()
    selector.deleteTriangle(4)
    assert.ok(clone.selectTriangleIds([0.5, 0.5]).includes(4))
    assert.ok(!selector.selectTriangleIds([0.5, 0.5]).includes(4))
})

test('inspection purges interleaved deleted slots in place and retains reference newest-first insertion order', () => {
    const points = [
        [0, 0],
        [4, 0],
        [0, 4]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const ids = Array.from({ length: 13 }, (_, i) => i + 1)
    for (const id of ids) {
        selector.bindTriangleNodes(id, [0, 1, 2])
    }
    const cell = selector.cells.get('0,0')
    const deleted = new Set([1, 3, 4, 7, 10, 13])
    for (const id of deleted) {
        selector.deleteTriangle(id)
    }
    // Circumcircle index reuses the indexed storage before the prior cell entry is inspected.
    // Spatial grid adds another entry for that binding and sees both during inspection.
    selector.bindTriangleNodes(7, [0, 1, 2])
    const retained = ids.filter((id) => !deleted.has(id) || id === 7).concat(7)
    assert.deepEqual(selector.selectTriangleIds([1, 1]), retained.toReversed())
    assert.equal(selector.cells.get('0,0'), cell)
    assert.deepEqual(cell, retained)
    const fork = selector.clone()
    for (const id of retained) {
        selector.deleteTriangle(id)
    }
    assert.deepEqual(selector.selectTriangleIds([1, 1]), [])
    assert.deepEqual(fork.selectTriangleIds([1, 1]), retained.toReversed())
})

test('first circle inspection after deletion and rebinding preserves coordinates, slot order and independent forks', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print: silence, printErr: silence })
    const positions = [
        [0, 0],
        [2, 0],
        [0, 2],
        [-2, 0]
    ]
    const first = [0, 1, 2]
    const second = [2, 0, 3]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(positions, positions)
    selector.bindTriangle(triangleState(2049, first), 2049)
    selector.bindTriangle(triangleState(2, first), 2)
    selector.deleteTriangle(2049)
    selector.deleteTriangle(2)
    selector.bindTriangle(triangleState(2, second), 2)
    const fork = selector.clone()
    const records = selector.circles
    assert.deepEqual([...records.keys()], [2049, 2])
    assert.equal(records, selector.circles)
    const firstCircle = reference.TraceDelaunayCircumcircle(first.map((node) => positions[node]))
    const secondCircle = reference.TraceDelaunayCircumcircle(second.map((node) => positions[node]))
    assert.deepEqual(records.get(2049), { center: firstCircle.center, radius: -1, radiusSquared: firstCircle.radiusSquared, nodes: first })
    assert.deepEqual(records.get(2), {
        center: secondCircle.center,
        radius: secondCircle.radius,
        radiusSquared: secondCircle.radiusSquared,
        nodes: second
    })
    assert.equal(fork.circles.get(2), records.get(2))
    fork.deleteTriangle(2)
    assert.equal(fork.circles.get(2).radius, -1)
    assert.equal(records.get(2).radius, secondCircle.radius)
})

test('nonstandard element keys and caller-owned typed triplets retain diagnostic map semantics', () => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    selector.bindTriangleNodes(3, [0, 1, 2])
    const nodes = new Uint32Array([2, 1, 0])
    selector.bindTriangleNodes('3', nodes)
    nodes.fill(1)
    assert.deepEqual([...selector.circles.keys()], [3, '3'])
    assert.deepEqual(selector.circles.get(3).nodes, [0, 1, 2])
    assert.deepEqual(selector.circles.get('3').nodes, new Uint32Array([2, 1, 0]))
})

test('a map-only diagnostic circle can be deleted without a numeric block', () => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2]
    ]
    const selector = buildCircleSelector(points, [{ id: 1, nodes: [0, 1, 2] }])
    selector.deleteTriangle(Symbol('unregistered'))
    selector.deleteTriangle(3n)
    const added = { center: [1, 1], radius: 1, radiusSquared: 1, nodes: [0, 1, 2] }
    selector.circles.set(128, added)
    selector.deleteTriangle(128)
    assert.equal(selector.circles.get(128), added)
    assert.equal(added.radius, -1)
    assert.deepEqual(selector.selectTriangleIds([1, 1]), [1])
})

test('public node snapshots observe the partially bound circle and preserve it when a copy fails', () => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    selector.bindTriangle(triangleState(3), 3)
    const nodes = [0, 1, 2]
    let observed
    const failure = new Error('node snapshot failed')
    nodes.slice = () => {
        observed = selector.circles.get(128)
        assert.ok(observed)
        assert.equal(Object.hasOwn(observed, 'nodes'), false)
        throw failure
    }
    assert.throws(
        () => selector.bindTriangleNodes(128, nodes),
        (error) => error === failure
    )
    assert.equal(selector.circles.get(128), observed)
    assert.deepEqual(selector.selectTriangleIds([1, 1]), [3])
    selector.deleteTriangle(128)
    assert.equal(observed.radius, -1)
})

test('intercepted circle setters run after the reference selection coefficients have been recorded', (t) => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2],
        [6, 6]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const original = DelaunayTriangles.describeCircumcircle2D
    t.mock.method(DelaunayTriangles, 'describeCircumcircle2D', (...args) => {
        const circle = original.apply(DelaunayTriangles, args)
        return Object.defineProperty(circle, 'nodes', {
            /** Emulates an observer updating the diagnostic radius during binding. */
            set() {
                circle.radius = 100
            }
        })
    })
    assert.equal(selector.bindTriangle(triangleState(1), 1), true)
    assert.equal(selector.circles.get(1).radius, 100)
    assert.deepEqual(selector.selectTriangleIds([5, 5]), [])
})

test('a circle observer keeps the returned record, custom squared radius and borrowed node triplet', (t) => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const original = DelaunayTriangles.describeCircumcircle2D
    let observed
    t.mock.method(DelaunayTriangles, 'describeCircumcircle2D', (...args) => {
        observed = original.apply(DelaunayTriangles, args)
        observed.radiusSquared = 123.5
        return observed
    })
    const nodes = [0, 1, 2]
    t.mock.method(ReplayStateExport, 'resolveTriangleNodes', () => nodes)
    selector.bindTriangle(triangleState(6), 6)
    assert.equal(selector.circles.get(6), observed)
    assert.equal(observed.nodes, nodes)
    observed.radiusSquared = 5
    selector.deleteTriangle(6)
    assert.equal(observed.radius, -1)
    assert.equal(selector.circles.get(6).radiusSquared, 5)
})

test('a replacement triangle vertex resolver can retain the triplet after an ordinary circle bind', (t) => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const nodes = [0, 1, 2]
    t.mock.method(ReplayStateExport, 'resolveTriangleNodes', () => nodes)
    selector.bindTriangle(triangleState(6), 6)
    nodes[0] = 2
    assert.equal(selector.circles.get(6).nodes, nodes)
})

test('a one-shot triangle vertex resolver retains its borrowed triplet after restoring itself', (t) => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const nodes = [0, 1, 2]
    const resolver = t.mock.method(ReplayStateExport, 'resolveTriangleNodes', () => {
        resolver.mock.restore()
        return nodes
    })
    selector.bindTriangle(triangleState(6), 6)
    nodes[0] = 2
    assert.equal(selector.circles.get(6).nodes, nodes)
})

test('binding looks up each observed resolver and constructor once, retaining the actual returned records', (t) => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const calls = []
    for (const [owner, name] of [
        [ReplayStateExport, 'resolveTriangleNodes'],
        [DelaunayTriangles, 'describeSelectionCircle2D'],
        [DelaunayTriangles, 'describeCircumcircle2D']
    ]) {
        const descriptor = Object.getOwnPropertyDescriptor(owner, name)
        t.after(() => Object.defineProperty(owner, name, descriptor))
        Object.defineProperty(owner, name, {
            configurable: true,
            get() {
                calls.push(name)
                return descriptor.value
            }
        })
    }
    assert.equal(selector.bindTriangle(triangleState(6), 6), true)
    assert.deepEqual(calls, ['resolveTriangleNodes', 'describeSelectionCircle2D', 'describeCircumcircle2D'])
    assert.deepEqual(selector.circles.get(6).nodes, [0, 1, 2])
})

test('custom triangle binders keep their call and mutable input ownership', () => {
    const points = [
        [0, 0],
        [2, 0],
        [0, 2]
    ]
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const original = selector.bindTriangleNodes
    let observed = null
    /**
     * Preserves an instrumentation hook's caller-owned argument.
     * @param {number} id Allocated triangle slot.
     * @param {number[]} nodes Original triangle node buffer.
     * @returns {boolean} Binding result from the selector.
     */
    selector.bindTriangleNodes = function (id, nodes) {
        observed = nodes
        return original.call(this, id, nodes)
    }
    assert.equal(selector.bindTriangle(triangleState(6), 6), true)
    observed.fill(0)
    assert.deepEqual(selector.circles.get(6).nodes, [0, 1, 2])
})

test('circle selection retains a live element whose indexed edge has left the link domain', () => {
    const points = [
        [0, 0],
        [1, 0],
        [0, 1]
    ]
    const state = triangleState(9)
    state.links = new IndexedLinkMap(state.links)
    state.computedCircleSelection = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    assert.equal(state.computedCircleSelection.bindTriangle(state, 9), true)
    state.links.delete(3)
    assert.equal(state.links.has(3), false)
    assert.deepEqual(ReplayCircumcircleSelection.collectOrderedCircumcircleCandidateTriangleIds(points, state, [0.25, 0.25]), [9])
    state.computedCircleSelection.deleteTriangle(9)
    assert.deepEqual(ReplayCircumcircleSelection.collectOrderedCircumcircleCandidateTriangleIds(points, state, [0.25, 0.25]), [])
})

test('circle and vertex filters retain reference integer cells at small scales and large offsets', () => {
    // The spatial grid uses distinct
    // positive and negative periods and truncates a fractional cell toward zero.
    for (const [coordinate, size, expected] of [
        [2.4e-13, 1e-13, 2],
        [-2.4e-13, 1e-13, -2],
        [2147483646.5, 1, 2147483646],
        [2147483647.5, 1, 0],
        [-2147483648.5, 1, 0],
        [2e12, 0.1, 484795489],
        [1, 0, -2147483648]
    ]) {
        assert.equal(computedCellIndex(coordinate, size), expected)
    }
    for (const offset of [0, 2 ** 31, -(2 ** 31)]) {
        const points = [
            [offset - 1, -1],
            [offset + 1, -1],
            [offset, 1]
        ]
        const selector = buildCircleSelector(points, [{ id: 1, nodes: [0, 1, 2] }])
        // At the lower signed boundary, the folded minimum exceeds the maximum.
        // The resulting integer interval is empty, so the grid registers no cells for the circle.
        assert.deepEqual(selector.selectTriangleIds([offset, 0]), offset < 0 ? [] : [1])
    }
})

test('a range refinement preserves trimmed frontier ownership during scaled mesh export', async () => {
    const bytes = buildPeriodicBsplineInnerWiresFixture({ reverseFace: true, uvSwapped: true })
    const params = { linearUnit: 'meter', linearDeflectionType: 'absolute_value', linearDeflection: 0.0001, angularDeflection: 1 }
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print: silence, printErr: silence })
    const expected = reference.ReadStepFile(bytes, params)
    assert.equal(expected.success, true)
    const actual = await ReadStepFile(bytes, params)
    assert.ok(isDeepStrictEqual(actual, expected), 'Face ranges, retained vertices and triangles must match WASM')
})
