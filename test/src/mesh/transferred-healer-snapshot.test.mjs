import { buildSharedCirclePlanarCylinderFixture } from '../helpers/shared-circle-planar-cylinder-fixture.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { EdgeSegmentOverrides } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import { inspectMeshRepairComponent } from '../../../src/mesh/sampler/wires/mesh-repair-snapshot.mjs'

// Read-only metadata that the transferred copy may share with the shape.
const SHARED_FIELDS = new Set([
    'faceBoundFirstTransferWireShifted',
    'faceBoundLoopIds',
    'faceBoundTransferSenses',
    'faceBoundEdgeCounts',
    'faceBoundLocalWireOrientations',
    'faceBoundSameSenses',
    'vertexTolerances'
])
const TOLERANCE_FIELDS = ['edgeToleranceById', 'vertexToleranceById', 'faceShapeToleranceById']

/**
 * Matches two snapshots of one source graph, including key order, property attributes, aliases and signed zeros.
 * @param {unknown} actual Value of the transferred copy.
 * @param {unknown} expected Value of the general descriptor-preserving copy.
 * @param {{pairs: Map<object, object>, reverse: Map<object, object>, shared: number}} state Matched objects and shared metadata count.
 * @param {string} path Property path for failure messages.
 * @returns {void}
 */
function assertSameSnapshot(actual, expected, state, path) {
    if (!expected || typeof expected !== 'object') {
        assert.ok(Object.is(actual, expected), path)
        return
    }
    // Both snapshots share the immutable transferred geometry.
    if (actual === expected) {
        return
    }
    if (state.pairs.has(actual) || state.reverse.has(expected)) {
        assert.equal(state.pairs.get(actual), expected, `${path}: alias`)
        assert.equal(state.reverse.get(expected), actual, `${path}: alias`)
        return
    }
    state.pairs.set(actual, expected)
    state.reverse.set(expected, actual)
    assert.equal(Object.getPrototypeOf(actual), Object.getPrototypeOf(expected), `${path}: prototype`)
    if (expected instanceof Map) {
        assert.equal(actual.size, expected.size, `${path}: size`)
        const entries = [...expected]
        let index = 0
        for (const [key, value] of actual) {
            assertSameSnapshot(key, entries[index][0], state, `${path}<key ${index}>`)
            assertSameSnapshot(value, entries[index][1], state, `${path}<${index}>`)
            index += 1
        }
        return
    }
    const keys = Reflect.ownKeys(expected)
    assert.deepEqual(Reflect.ownKeys(actual), keys, `${path}: keys`)
    for (const key of keys) {
        const name = `${path}.${String(key)}`
        const field = Object.getOwnPropertyDescriptor(actual, key)
        const reference = Object.getOwnPropertyDescriptor(expected, key)
        for (const attribute of ['writable', 'enumerable', 'configurable']) {
            assert.equal(field[attribute], reference[attribute], name)
        }
        if (key === 'surface') {
            // Evaluators have independent identities in every snapshot and refer to the same geometry.
            assert.notEqual(field.value, reference.value, name)
            assert.equal(field.value.type, reference.value.type, name)
            assert.equal(field.value.origin, reference.value.origin, name)
        } else if (SHARED_FIELDS.has(key)) {
            assert.deepStrictEqual(field.value, reference.value, name)
            state.shared += Number(field.value !== reference.value)
        } else {
            assertSameSnapshot(field.value, reference.value, state, name)
        }
    }
}

/**
 * Lists every wire edge of an incidence table.
 * @param {Map<number, object[]>} owners Incidences by edge identity.
 * @returns {object[]} Edge occurrences in traversal order, with repetitions.
 */
function wireEdges(owners) {
    return [...owners.values()].flat().flatMap((owner) => owner.faceBoundEdges.flat())
}

/**
 * Captures the copy made for a caller that does not own the incidence records. It clones every field descriptor by descriptor.
 * @param {Map<object[], object>} component Supported face records by first wire.
 * @param {Map<number, object[]>} owners Incidences by edge identity.
 * @param {object} settings Settings with the tolerance maps of the shape.
 * @param {object} input Active serial import lifetime.
 * @returns {{faces: Map<object[], object>, owners: Map<number, object[]>}} Copied faces and incidences.
 */
function generalSnapshot(component, owners, settings, input) {
    let snapshot = null
    inspectMeshRepairComponent(component, owners, settings, input, (faces, copiedOwners) => {
        snapshot = { faces, owners: copiedOwners }
        return new Map()
    })
    return snapshot
}

for (const [model, bytes] of [
    ['rounded cap', buildSharedCirclePlanarCylinderFixture()],
    ['perforated spline band', buildPeriodicBsplineInnerWiresFixture()],
    ['extruded spline and planar return', buildBsplineExtrusionWireFixture({ cap: { first: true, returnSegments: 4 } }).bytes]
]) {
    test(`the transferred checker copy of a ${model} equals the general copy`, async () => {
        const original = EdgeSegmentOverrides.defer
        const state = { shapes: 0, shared: 0 }
        EdgeSegmentOverrides.defer = (faces, settings) => {
            const owners = settings.edgeOwnerSamplingInputs
            const component = new Map()
            for (const owner of [...owners.values()].flat()) {
                if (['plane', 'bspline_surface', 'linear_extrusion'].includes(owner.surface?.type) && owner.faceBoundEdges?.length) {
                    component.set(owner.faceBoundEdges[0], owner)
                }
            }
            const input = StepMeshingScope.capturePrivateStepGeometryInput([...component.values()][0]?.surface)
            if (component.size > 0 && input) {
                const tolerances = TOLERANCE_FIELDS.map((field) => [...settings[field]])
                const sources = wireEdges(owners).map((edge) => [edge, edge.start, [...edge.start], edge.vertexTolerances])
                inspectMeshRepairComponent(
                    component,
                    owners,
                    settings,
                    input,
                    (copiedFaces, copiedOwners, copiedSettings) => {
                        const expected = generalSnapshot(component, owners, settings, input)
                        const match = { pairs: new Map(), reverse: new Map(), shared: 0 }
                        assertSameSnapshot(copiedFaces, expected.faces, match, 'faces')
                        assertSameSnapshot(copiedOwners, expected.owners, match, 'owners')
                        state.shared += match.shared
                        for (const [index, field] of TOLERANCE_FIELDS.entries()) {
                            assert.deepEqual([...copiedSettings[field]], tolerances[index])
                            copiedSettings[field].set(-1, 1)
                        }
                        // The checker moves points and publishes a new tolerance pair on its own records only.
                        for (const edge of new Set(wireEdges(copiedOwners))) {
                            edge.start[0] += 1
                            edge.vertexTolerances = [1, 1]
                            edge.startVertexId = null
                        }
                        return new Map([...copiedFaces.keys()].map((wire) => [wire, false]))
                    },
                    true
                )
                for (const [edge, start, values, vertexTolerances] of sources) {
                    assert.equal(edge.start, start)
                    assert.ok(values.every((value, axis) => Object.is(value, start[axis])))
                    assert.equal(edge.vertexTolerances, vertexTolerances)
                    assert.notEqual(edge.startVertexId, null)
                }
                for (const [index, field] of TOLERANCE_FIELDS.entries()) {
                    assert.deepEqual([...settings[field]], tolerances[index])
                }
                state.shapes += 1
            }
            return original.call(EdgeSegmentOverrides, faces, settings)
        }
        try {
            assert.equal((await ReadStepFile(bytes, null)).success, true)
        } finally {
            EdgeSegmentOverrides.defer = original
        }
        assert.ok(state.shapes > 0)
        // Proves that the transferred path ran: the general copy never shares these arrays.
        assert.ok(state.shared > 0)
    })
}
