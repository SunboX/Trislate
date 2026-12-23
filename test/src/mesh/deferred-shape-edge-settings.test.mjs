import { sharedArcCap } from './reference-meshing-trace-parity.helpers.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { EdgePointOverrides } from '../../../src/mesh/sampler/sampling/overrides/point.mjs'
import { EdgeSegmentOverrides } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import {
    resolveFirstPlacedSharedEdgePointOverrides,
    unplacedEdgePolygonFaces
} from '../../../src/mesh/settings/placed-shared-edge-settings.mjs'
import { buildSharedCirclePlanarCylinderFixture } from '../helpers/shared-circle-planar-cylinder-fixture.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { buildSteppedSleeveFixture } from '../helpers/stepped-sleeve-fixture.mjs'

const MODELS = [
    sharedArcCap().bytes,
    buildSharedCirclePlanarCylinderFixture(),
    buildPeriodicBsplineInnerWiresFixture(),
    buildBsplineExtrusionWireFixture({ cap: { returnSegments: 4 } }).bytes,
    buildSteppedSleeveFixture({
        sections: [
            [4, 3],
            [3, 2],
            [5, 4]
        ],
        bore: 1.6
    })
]

/**
 * Runs one operation with a replaced static method and restores the method afterwards.
 * @param {Function} owner Class that owns the method.
 * @param {string} name Static method name.
 * @param {function(Function): Function} wrap Builds the replacement from the original method.
 * @param {function(): Promise<void>} operation Import that reaches the method.
 * @returns {Promise<void>} Completion of the operation.
 */
async function withWrappedMethod(owner, name, wrap, operation) {
    const original = owner[name]
    owner[name] = wrap(original)
    try {
        await operation()
    } finally {
        owner[name] = original
    }
}

/**
 * Builds a translation.
 * @param {number} x Offset along the first axis.
 * @returns {number[][]} Affine placement.
 */
function translation(x) {
    return [
        [1, 0, 0, x],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1]
    ]
}

test('deferred segment counts equal the complete pass and ignore later tolerance edits', async () => {
    let shapes = 0
    let counted = 0
    for (const bytes of MODELS) {
        await withWrappedMethod(
            EdgeSegmentOverrides,
            'defer',
            (defer) => (faces, settings) => {
                const expected = EdgeSegmentOverrides.build(faces, settings)
                const deferred = defer.call(EdgeSegmentOverrides, faces, settings)
                assert.equal(deferred instanceof Map, false, 'a serial private import defers the pass')
                const saved = ['edgeToleranceById', 'vertexToleranceById', 'faceShapeToleranceById'].map((field) => [
                    settings[field],
                    [...settings[field]]
                ])
                for (const [map, entries] of saved) {
                    for (const [key] of entries) {
                        map.set(key, 0.5)
                    }
                }
                const ids = new Set(faces.flatMap((face) => face.bounds.flatMap((bound) => bound.edges.map((edge) => edge.id))))
                for (const id of ids) {
                    assert.equal(deferred.get(id), expected.get(id))
                }
                for (const [map, entries] of saved) {
                    for (const [key, value] of entries) {
                        map.set(key, value)
                    }
                }
                shapes += 1
                counted += expected.size
                return deferred
            },
            async () => assert.equal((await ReadStepFile(bytes, null)).success, true)
        )
    }
    assert.ok(shapes >= MODELS.length)
    assert.ok(counted > 0, 'at least one shape has a shared plane-cylinder circle')
})

test('callers outside a private import receive the complete segment Map', () => {
    const settings = {
        edgeToleranceById: new Map(),
        vertexToleranceById: new Map(),
        faceShapeToleranceById: new Map(),
        edgeOwnerSamplingInputs: new Map()
    }
    assert.deepEqual(EdgeSegmentOverrides.defer([], settings), new Map())
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        // Ordinary Maps have no copy-on-write fork that could retain this call's tolerances.
        assert.ok(EdgeSegmentOverrides.defer([], settings) instanceof Map)
        assert.ok(StepMeshingScope.withoutPrivateStepMeshingInputs(() => EdgeSegmentOverrides.defer([], settings)) instanceof Map)
    })
})

test('the search for a first shared polygon is empty exactly when the complete build is empty', async () => {
    const found = { empty: 0, published: 0 }
    for (const bytes of MODELS) {
        await withWrappedMethod(
            EdgePointOverrides,
            'build',
            (build) => (faces, settings) => {
                const result = build.call(EdgePointOverrides, faces, settings)
                for (const subset of [faces, ...(faces ?? []).map((face) => [face])]) {
                    const complete = subset === faces ? result : build.call(EdgePointOverrides, subset, settings)
                    const first = EdgePointOverrides.findFirst(subset, settings)
                    assert.equal(first.size === 0, complete.size === 0)
                    assert.ok([...first.keys()].every((id) => complete.has(id)))
                    found[first.size === 0 ? 'empty' : 'published'] += 1
                }
                return result
            },
            async () => assert.equal((await ReadStepFile(bytes, null)).success, true)
        )
    }
    assert.ok(found.empty > 0 && found.published > 0, JSON.stringify(found))
    assert.equal(EdgePointOverrides.findFirst(null, {}).size, 0)
})

test('unplaced polygons are built only for faces whose topology reads them', () => {
    /**
     * Builds a topology of single-edge faces.
     * @param {...number} edgeIds Edge identity of each face.
     * @returns {{groups: {faces: object[]}[]}} Topology with one body group.
     */
    const topologyOf = (...edgeIds) => ({ groups: [{ faces: edgeIds.map((id) => ({ bounds: [{ edges: [{ id }] }] })) }] })
    const shared = topologyOf(1, 2)
    const other = topologyOf(3)
    // Its first face owns an edge of `shared`, so that face may publish the polygon `shared` reads.
    const neighbor = topologyOf(2, 4)
    const identity = translation(0)
    const moved = translation(3)
    const faces = [neighbor, shared, other].flatMap((topology) => topology.groups[0].faces)
    const [neighborDonor, , ...sharedFaces] = faces.slice(0, 4)
    const otherFaces = faces.slice(4)
    /**
     * Builds a free-shape scope.
     * @param {Array<[object|null, number[][]|null, number[][]|undefined]>} nodes Topology, placement and working placement by node.
     * @returns {object} Scope read by the settings stage.
     */
    const scope = (nodes) => ({
        faces,
        nodeIds: nodes.map((node, index) => index),
        topologiesByNodeId: new Map(nodes.map(([topology], index) => [index, topology])),
        surfaceTransformsByNodeId: new Map(nodes.map(([, matrix], index) => [index, matrix])),
        workingSurfaceTransformsByNodeId: new Map(nodes.map(([, , matrix], index) => [index, matrix]))
    })
    const cases = [
        [[[shared, moved, moved]], []],
        [[[shared, moved, undefined]], []],
        // Document coordinates stay in place while the working transform does not.
        [[[shared, identity, moved]], []],
        [[[shared, identity, identity]], [neighborDonor, ...sharedFaces]],
        [[[shared, identity, undefined]], [neighborDonor, ...sharedFaces]],
        // Only the first owner decides; a later identity occurrence reuses its polygons.
        [
            [
                [shared, moved, moved],
                [shared, identity, identity]
            ],
            []
        ],
        [
            [
                [shared, identity, identity],
                [shared, moved, moved]
            ],
            [neighborDonor, ...sharedFaces]
        ],
        [
            [
                [shared, moved, moved],
                [other, identity, identity]
            ],
            otherFaces
        ],
        [[[null, moved, moved]], faces],
        [[[shared, null, undefined]], faces]
    ]
    for (const [nodes, expected] of cases) {
        assert.deepStrictEqual(unplacedEdgePolygonFaces(scope(nodes)), expected)
        // Reference: the resolver returns the unplaced Map itself when it does not rebuild the polygons.
        const unplaced = new Map([[1, {}]])
        const prepared = new WeakMap()
        const reads = nodes.some(
            ([topology, matrix, workingMatrix]) =>
                !topology ||
                !matrix ||
                resolveFirstPlacedSharedEdgePointOverrides(topology, { edgePointOverrides: unplaced }, matrix, workingMatrix, prepared) ===
                    unplaced
        )
        assert.equal(reads, expected.length > 0)
    }
    const { topologiesByNodeId, ...withoutTopologies } = scope([[shared, moved, moved]])
    assert.ok(topologiesByNodeId)
    assert.strictEqual(unplacedEdgePolygonFaces(withoutTopologies), faces)
})
