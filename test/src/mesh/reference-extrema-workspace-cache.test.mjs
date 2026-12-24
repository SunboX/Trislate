import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { BsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createExactDataKey } from '../../../src/runtime/data-utils.mjs'
import {
    registerProjectionSurface,
    resolveExtremaWorkspace,
    resolveUnseededProjection,
    withExtremaWorkspaceCache
} from '../../../src/brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linker.mjs'

/** Creates independent geometry descriptors that share exact values, without sharing source arrays. */
function surfaceFor(rational = false) {
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 3, 0]
            ],
            [
                [2, 0, 0],
                [2, 3, 1]
            ]
        ]
    }
    if (rational)
        surface.weights = [
            [1, 0.8],
            [1.2, 1]
        ]
    return surface
}

test('exact geometry keys preserve hidden data, sparse arrays, signed zero and exceptional scalars', () => {
    assert.notEqual(createExactDataKey([0]), createExactDataKey([-0]))
    assert.notEqual(createExactDataKey([undefined]), createExactDataKey(new Array(1)))
    assert.notEqual(createExactDataKey(NaN), createExactDataKey('NaN'))
    const first = [1, 2]
    const second = [1, 2]
    Object.defineProperty(second, 'parameterPeriod', { value: 3 })
    assert.notEqual(createExactDataKey(first), createExactDataKey(second))
    const object = { x: 1 }
    Object.defineProperty(object, 'workingScale', { value: 25.4 })
    assert.notEqual(createExactDataKey(object), createExactDataKey({ x: 1 }))
    let accessed = false
    Object.defineProperty(object, 'dynamic', {
        get() {
            accessed = true
            return 1
        }
    })
    assert.equal(createExactDataKey(object), null)
    assert.equal(accessed, false)
    assert.equal(createExactDataKey({ [Symbol('private')]: 1 }), null)
})

test('extrema workspace cache owns one synchronous scope and keys every geometry and grid value exactly', () => {
    let builds = 0
    /** Allocates independent scratch to make cache ownership observable. */
    const build = () => ({ data: new Float64Array([++builds]), busy: false })
    const surface = surfaceFor()
    const u = [0, 0.5, 1]
    const v = [0, 1]
    let first
    withExtremaWorkspaceCache(() => {
        first = resolveExtremaWorkspace(surface, u, v, build)
        assert.equal(resolveExtremaWorkspace(structuredClone(surface), u.slice(), v.slice(), build), first)
        withExtremaWorkspaceCache(() => assert.equal(resolveExtremaWorkspace(surface, u, v, build), first))
        assert.notEqual(resolveExtremaWorkspace(surface, [-0, 0.5, 1], v, build), first)
        assert.notEqual(resolveExtremaWorkspace(surface, [0, 0.5000000000000001, 1], v, build), first)
        surface.controlPoints[1][1][2] += 0.01
        assert.notEqual(resolveExtremaWorkspace(surface, u, v, build), first)
        surface.controlPoints[1][1][2] -= 0.01
        assert.equal(resolveExtremaWorkspace(surface, u, v, build), first)
    })
    withExtremaWorkspaceCache(() => assert.notEqual(resolveExtremaWorkspace(surface, u, v, build), first))
    assert.notEqual(resolveExtremaWorkspace(surface, u, v, build), first)
})

test('reused reference extrema grids retain all ordered roots and detach results across targets and rational supports', () => {
    for (const rational of [false, true]) {
        const surface = surfaceFor(rational)
        const targets = [
            [0.3, 0.4, 0.7],
            [1.7, 2.6, 0.4],
            [-0.1, 0.5, 0.3]
        ]
        const expected = targets.map((point) => BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(surface, point))
        withExtremaWorkspaceCache(() => {
            for (let pass = 0; pass < 2; pass += 1) {
                for (const [index, point] of targets.entries()) {
                    const actual = BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(structuredClone(surface), point)
                    assert.deepEqual(actual, expected[index])
                    actual.uv.fill(999)
                    actual.solutions[0].uv.fill(999)
                }
            }
        })
    }
})

test('oversized scratch bypasses the workspace ceiling without evicting useful smaller grids', () => {
    withExtremaWorkspaceCache(() => {
        const surface = surfaceFor()
        const small = resolveExtremaWorkspace(surface, [0, 0.5, 1], [0, 1], () => ({ data: new Float64Array(10) }))
        /** Allocates a workspace above the byte ceiling. */
        const build = () => ({ data: new Uint8Array(65 * 1024 * 1024) })
        const first = resolveExtremaWorkspace(surface, [0, 1], [0, 1], build)
        assert.notEqual(resolveExtremaWorkspace(surface, [0, 1], [0, 1], build), first)
        assert.equal(
            resolveExtremaWorkspace(surface, [0, 0.5, 1], [0, 1], () => null),
            small
        )
    })
})

test('retained grid block bounds count toward the operation workspace limit', () => {
    withExtremaWorkspaceCache(() => {
        const surface = surfaceFor()
        const bounds = new Float64Array((64 * 1024 * 1024) / Float64Array.BYTES_PER_ELEMENT)
        /**
         * Returns a block table which exceeds the byte limit together with its cache key.
         * @returns {{blocks: {bounds: Float64Array}}} A fresh workspace sharing the test allocation.
         */
        const build = () => ({ blocks: { bounds } })
        const first = resolveExtremaWorkspace(surface, [0, 1], [0, 1], build)
        assert.notEqual(resolveExtremaWorkspace(surface, [0, 1], [0, 1], build), first)
    })
})

test('a retained initialization key respects grid eviction, changed axes and publication of its support', () => {
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => withExtremaWorkspaceCache(() => {
        const entity = { linkedArgs: retainLinkedStepArguments([]) }
        const surface = StepGeometryScope.resolveDescriptor('surface', entity, () => surfaceFor())
        const owner = StepMeshingScope.surfacePolynomialState(surface)
        const entry = new BsplineSurfaceEvaluationContext().resolveSurface(surface)
        const [u, v] = entry.resolveExtremaParameters(owner, [[0, 1], [0, 1]], [0, 0], () => [[0, 0.5, 1], [0, 1]])
        let builds = 0
        /**
         * Allocates one reference grid and identifies its independent target scratch.
         * @returns {{data: Uint8Array, generation: number}} Workspace occupying more than half of the operation budget.
         */
        const build = () => ({ data: new Uint8Array(33 * 1024 * 1024), generation: ++builds })
        const first = resolveExtremaWorkspace(surface, u, v, build)
        assert.equal(resolveExtremaWorkspace(surface, u, v, build), first)
        const negativeZero = resolveExtremaWorkspace(surface, [-0, 0.5, 1], v, build)
        assert.notEqual(negativeZero, first)
        const rebuilt = resolveExtremaWorkspace(surface, u, v, build)
        assert.notEqual(rebuilt, first)
        assert.equal(resolveExtremaWorkspace(surface, u, v, build), rebuilt)
        StepMeshingScope.exposeGeometry()
        surface.controlPoints[0][0][2] += 0.125
        assert.notEqual(resolveExtremaWorkspace(surface, u, v, build), rebuilt)
        assert.equal(builds, 4)
    })))
})

test('owned support tokens share exact grids with foreign copies and expire with descriptor ownership', async () => {
    const entity = { linkedArgs: retainLinkedStepArguments([]) }
    const u = [0, 0.5, 1]
    const v = [0, 1]
    let owned
    let retained
    let builds = 0
    /** Provides distinguishable internal grids while retaining the real cache selection. */
    const build = () => ({ data: new Float64Array([++builds]) })
    withExtremaWorkspaceCache(() => {
        StepGeometryScope.withScope(() => {
            owned = StepGeometryScope.resolveDescriptor('surface', entity, () => surfaceFor(true))
            retained = resolveExtremaWorkspace(owned, u, v, build)
            assert.equal(resolveExtremaWorkspace(owned, u, v, build), retained)
            assert.equal(resolveExtremaWorkspace(structuredClone(owned), u, v, build), retained)
            assert.notEqual(resolveExtremaWorkspace(owned, [-0, 0.5, 1], v, build), retained)
        })
        owned.controlPoints[0][0][2] = 0.1
        assert.notEqual(resolveExtremaWorkspace(owned, u, v, build), retained)
        StepGeometryScope.withScope(() => {
            const changed = StepGeometryScope.resolveDescriptor('surface', entity, () => owned)
            assert.notEqual(resolveExtremaWorkspace(changed, u, v, build), retained)
        })
    })
})

test('unseeded private projections preserve numerical inputs, independent outputs and diagnostic publication', () => {
    const entity = { linkedArgs: retainLinkedStepArguments([]) }
    let calls = 0
    /** @returns {number[]} Distinct UV to identify each fresh projection. */
    const project = () => [++calls, 0]
    StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => withExtremaWorkspaceCache(() => {
        const source = StepGeometryScope.resolveDescriptor('surface', entity, () => surfaceFor(true))
        const first = registerProjectionSurface(source, structuredClone(source))
        const second = registerProjectionSurface(source, structuredClone(source))
        resolveUnseededProjection(first, [-0, 1, 2], 1e-7, project)[0] = 15
        assert.deepEqual(resolveUnseededProjection(second, [-0, 1, 2], 1e-7, project), [1, 0])
        assert.deepEqual(resolveUnseededProjection(first, [0, 1, 2], 1e-7, project), [2, 0])
        assert.deepEqual(resolveUnseededProjection(first, [-0, 1, 2], 2e-7, project), [3, 0])
        second.controlPoints[0][0][0] = 1
        assert.deepEqual(resolveUnseededProjection(second, [-0, 1, 2], 1e-7, project), [4, 0])
        assert.deepEqual(resolveUnseededProjection(structuredClone(first), [-0, 1, 2], 1e-7, project), [5, 0])
        StepMeshingScope.exposeGeometry()
        assert.deepEqual(resolveUnseededProjection(first, [-0, 1, 2], 1e-7, project), [6, 0])
    })))
})

test('reading a retained workspace leaves its place in the lookup table unchanged', (t) => {
    const surfaces = Array.from({ length: 5 }, (unused, index) => ({ ...surfaceFor(), uDomain: [0, 1 + index] }))
    withExtremaWorkspaceCache(() => {
        /**
         * Reads the workspaces of all surfaces, or builds them.
         * @returns {object[]} Workspaces.
         */
        const read = () =>
            surfaces.map((surface) => resolveExtremaWorkspace(surface, [0, 1], [0, 1], () => ({ data: new Float64Array(1), busy: false })))
        const built = read()
        // Each deleted and repeated entry of a table makes its later reads slower.
        const removals = t.mock.method(Map.prototype, 'delete')
        for (let attempt = 0; attempt < 3; attempt += 1) {
            assert.ok(read().every((workspace, index) => workspace === built[index]))
        }
        assert.equal(removals.mock.callCount(), 0)
        removals.mock.restore()
    })
})
