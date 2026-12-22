import assert from 'node:assert/strict'
import test from 'node:test'
import { captureMeshRepairSnapshot } from '../helpers/mesh-repair-snapshot.mjs'

test('a checker follows preceding replacements across periodic wires in transfer order', () => {
    const edges = [1, 2, 3].map((id) => ({ id, curveType: 'CIRCLE' }))
    const plane = { surface: { type: 'plane' }, faceBoundEdges: [[edges[0]]] }
    const cone = { surface: { type: 'cone' }, faceBoundEdges: [[edges[0]], [edges[1]]] }
    const cylinder = { surface: { type: 'cylinder' }, faceBoundEdges: [[edges[1]], [edges[2]]] }
    const earlier = { surface: { type: 'sphere' }, faceBoundEdges: [[edges[2]]] }
    const later = { surface: { type: 'torus' }, faceBoundEdges: [[edges[2]]] }
    const owners = new Map([[1, [plane, cone]], [2, [cylinder, cone]], [3, [earlier, cylinder, later]]])
    const component = new Map([[plane.faceBoundEdges[0], plane]])
    const snapshot = captureMeshRepairSnapshot(component, owners, {})
    const copiedCone = snapshot.owners.get(1)[1]
    const copiedCylinder = snapshot.owners.get(2)[0]
    assert.equal(snapshot.owners.get(2)[1], copiedCone)
    assert.equal(snapshot.owners.get(3)[1], copiedCylinder)
    assert.deepEqual(snapshot.owners.get(3).map((owner) => owner.surface.type), ['sphere', 'cylinder'])
    assert.equal(copiedCone.faceBoundEdges[1][0], copiedCylinder.faceBoundEdges[0][0])
    assert.notEqual(copiedCone.faceBoundEdges[1][0], edges[1])
})

test('checker snapshots isolate topology while sharing immutable transferred geometry', () => {
    const curve = {
        name: 'B_SPLINE_CURVE_WITH_KNOTS',
        linkedArgs: [
            2,
            [
                [0, 0, 0],
                [1, 2, 0],
                [2, 0, 0]
            ]
        ]
    }
    const surface = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }
    const pcurve = {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: [
            [-0, 0],
            [1, 2]
        ],
        domain: [0, 1]
    }
    Object.defineProperty(pcurve, 'workingUnitPcurve', {
        value: {
            controlPoints: [
                [-0, 0],
                [10, 20]
            ]
        }
    })
    const edge = {
        id: 7,
        curve,
        start: [-0, 0, 0],
        end: [2, 0, 0],
        transferredParameterRange: [0, 0.9],
        transferredOwnerPcurve: { sourceCurve: curve, pcurve }
    }
    const bound = [edge]
    const owner = { faceId: 11, edge, surface, boundEdges: bound, faceBoundEdges: [bound] }
    const owners = new Map([[edge.id, [owner]]])
    const component = new Map([[bound, owner]])
    const settings = {
        edgeToleranceById: new Map([[7, 1e-7]]),
        vertexToleranceById: new Map([[3, 2e-7]]),
        faceShapeToleranceById: new Map([[11, 3e-7]])
    }
    const snapshot = captureMeshRepairSnapshot(component, owners, settings)
    const copy = snapshot.owners.get(7)[0]
    assert.equal(snapshot.faces.get(copy.boundEdges), copy)
    assert.equal(copy.faceBoundEdges[0], copy.boundEdges)
    assert.equal(copy.edge, copy.boundEdges[0])
    assert.equal(copy.edge.curve, curve)
    assert.notEqual(copy.surface, surface)
    assert.equal(copy.surface.origin, surface.origin)
    assert.equal(copy.boundEdges, copy.faceBoundEdges[0])
    assert.equal(snapshot.failures.get(bound), copy)
    assert.notEqual(copy.edge.transferredOwnerPcurve.pcurve, pcurve)
    assert.equal(Object.is(copy.edge.start[0], -0), true)
    copy.edge.start[0] = 42
    copy.edge.transferredParameterRange[1] = 0.8
    copy.edge.transferredOwnerPcurve.pcurve.controlPoints[0][0] = 43
    copy.edge.transferredOwnerPcurve.pcurve.workingUnitPcurve.controlPoints[1][0] = 44
    snapshot.settings.edgeToleranceById.set(7, 45)
    snapshot.settings.vertexToleranceById.set(3, 46)
    snapshot.settings.faceShapeToleranceById.set(11, 47)
    assert.equal(Object.is(edge.start[0], -0), true)
    assert.deepEqual(edge.transferredParameterRange, [0, 0.9])
    assert.equal(Object.is(pcurve.controlPoints[0][0], -0), true)
    assert.equal(pcurve.workingUnitPcurve.controlPoints[1][0], 10)
    assert.equal(settings.edgeToleranceById.get(7), 1e-7)
    assert.equal(settings.vertexToleranceById.get(3), 2e-7)
    assert.equal(settings.faceShapeToleranceById.get(11), 3e-7)
})

test('checker snapshots preserve shared numeric arrays and unusual array properties', () => {
    const ordinary = [-0, Infinity, NaN]
    const sparse = [1, , 3]
    Object.defineProperty(sparse, 'retained', { value: { flag: true }, enumerable: false })
    const fixed = [4, 5]
    Object.defineProperty(fixed, '0', { value: 4, writable: false, enumerable: true, configurable: true })
    let reads = 0
    const accessor = []
    Object.defineProperty(accessor, '0', {
        get() {
            reads += 1
            return 7
        },
        enumerable: true,
        configurable: true
    })
    const edge = { id: 1, start: ordinary, end: ordinary, sparse, fixed, accessor }
    const bound = [edge]
    const owner = { faceId: 1, edge, boundEdges: bound, faceBoundEdges: [bound] }
    const copy = captureMeshRepairSnapshot(new Map([[bound, owner]]), new Map([[1, [owner]]]), {}).owners.get(1)[0].edge

    assert.notEqual(copy.start, ordinary)
    assert.equal(copy.start, copy.end)
    assert.equal(Object.is(copy.start[0], -0), true)
    assert.equal(Number.isNaN(copy.start[2]), true)
    assert.equal(1 in copy.sparse, false)
    assert.deepEqual(Object.getOwnPropertyDescriptor(copy.sparse, 'retained'), {
        value: { flag: true },
        writable: false,
        enumerable: false,
        configurable: false
    })
    assert.notEqual(copy.sparse.retained, sparse.retained)
    assert.equal(Object.getOwnPropertyDescriptor(copy.fixed, '0').writable, false)
    assert.equal(reads, 0)
    assert.equal(Object.getOwnPropertyDescriptor(copy.accessor, '0').get, Object.getOwnPropertyDescriptor(accessor, '0').get)
})

test('private topology copies preserve inherited setters, own descriptors and cross-owner cycles', () => {
    const field = Symbol('edge extension')
    const hidden = Symbol('topological provenance')
    let writes = 0
    let reads = 0
    const start = [-0, 1, 2]
    const extra = Object.create(null)
    const edge = { id: 7, start, extra }
    const reversed = { id: 7, end: start, extra }
    const firstBound = [edge]
    const secondBound = [reversed]
    const first = { edge, boundEdges: firstBound, faceBoundEdges: [firstBound] }
    const second = { edge: reversed, boundEdges: secondBound, faceBoundEdges: [secondBound] }
    const component = new Map([[firstBound, first], [secondBound, second]])
    const owners = new Map([[7, [first, second]]])
    extra.owners = owners
    Object.defineProperties(edge, {
        [field]: { value: start, writable: true, configurable: true, enumerable: true },
        [hidden]: {
            get() {
                reads += 1
                return start
            },
            configurable: true
        },
        ['__proto__']: { value: extra, writable: true, configurable: true, enumerable: true }
    })
    Object.defineProperty(Object.prototype, field, {
        set() {
            writes += 1
        },
        configurable: true
    })
    try {
        const snapshot = captureMeshRepairSnapshot(component, owners, {})
        const [forward, backward] = snapshot.owners.get(7)
        const copy = forward.edge
        assert.equal(writes, 0)
        assert.equal(reads, 0)
        assert.deepEqual(Reflect.ownKeys(copy), Reflect.ownKeys(edge))
        assert.equal(Object.getPrototypeOf(copy), Object.prototype)
        assert.equal(Object.getPrototypeOf(copy.extra), null)
        assert.deepEqual(Object.getOwnPropertyDescriptor(copy, hidden), Object.getOwnPropertyDescriptor(edge, hidden))
        assert.deepEqual(Object.getOwnPropertyDescriptor(copy, field), {
            value: copy.start,
            writable: true,
            configurable: true,
            enumerable: true
        })
        assert.equal(copy.__proto__, copy.extra)
        assert.equal(copy.extra, backward.edge.extra)
        assert.notEqual(copy.extra.owners, owners)
        assert.equal(copy.extra.owners.get(7), snapshot.owners.get(7))
        assert.equal(copy.start, backward.edge.end)
        assert.notEqual(copy.start, start)
        assert.notEqual(copy.extra, extra)
        assert.ok(Object.is(backward.edge.end[0], -0))
        copy.start[0] = 5
        assert.ok(Object.is(start[0], -0))
        assert.equal(snapshot.faces.get(backward.boundEdges), backward)
    } finally {
        delete Object.prototype[field]
    }
})
