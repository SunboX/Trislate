import { PlanarWireOrientation } from '../../../src/brep/planar/wires/wire-orientation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { buildPlanarWorkingWires } from '../../../src/brep/planar/wires/working-wires.mjs'
import { buildSplinePrism } from '../../helpers/spline-prism.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Builds one clockwise triangle with distinct per-vertex tolerance snapshots.
 * @returns {{sameSense:boolean,edges:object[]}} Directed bound with local and transferred tolerances.
 */
function triangularBound() {
    const points = [
        [0, 0, 0],
        [0, 1, 0],
        [1, 0, 0]
    ]
    const vertex = [1e-7, 3e-6, 7e-6],
        transferred = [2e-7, 5e-6, 9e-6]
    return {
        sameSense: true,
        edges: points.map((point, index) => {
            const next = (index + 1) % points.length,
                end = points[next]
            const length = Math.hypot(end[0] - point[0], end[1] - point[1])
            const direction = [(end[0] - point[0]) / length, (end[1] - point[1]) / length]
            const curve = { type: 'line', origin: point.slice(0, 2), direction }
            return {
                id: index + 1,
                startVertexId: index + 101,
                endVertexId: next + 101,
                start: point,
                end,
                curveMatchesEdgeOrientation: true,
                sameSense: true,
                vertexTolerances: [vertex[index], vertex[next]],
                transferredVertexTolerances: [transferred[index], transferred[next]],
                geometryTransfer: {
                    curve,
                    curveType: 'line',
                    range: [0, length],
                    /**
                     * Evaluates the exact synthetic line pcurve.
                     * @param {number} parameter Distance along the edge.
                     * @returns {number[]} Plane coordinates of the point.
                     */
                    value2d(parameter) {
                        return curve.origin.map((value, axis) => value + parameter * direction[axis])
                    }
                }
            }
        })
    }
}

/**
 * Reads tolerance ownership independently of edge occurrence ordering.
 * @param {{edges:object[]}} bound Source or reoriented wire.
 * @param {'vertexTolerances'|'transferredVertexTolerances'} field Endpoint tolerance snapshot.
 * @returns {Map<number,number>} Tolerance keyed by physical vertex.
 */
function toleranceOwners(bound, field) {
    const owners = new Map()
    for (const edge of bound.edges) {
        owners.set(edge.startVertexId, edge[field][0])
        owners.set(edge.endVertexId, edge[field][1])
    }
    return new Map([...owners].sort((a, b) => a[0] - b[0]))
}

for (const [name, reverse] of [
    ['orientation repair', (bound) => PlanarWireOrientation.orientWires([bound])[0]],
    [
        'forward working traversal',
        (bound) => buildPlanarWorkingWires({ surface: { type: 'PLANE' }, sameSense: false, bounds: [bound] }).bounds[0]
    ]
]) {
    test(`${name} keeps both tolerance snapshots attached to their physical vertices`, () => {
        const bound = triangularBound(),
            original = structuredClone(bound.edges.map(({ geometryTransfer, ...edge }) => edge))
        const actual = reverse(bound)
        assert.notStrictEqual(actual.edges[0], bound.edges[0])
        for (const field of ['vertexTolerances', 'transferredVertexTolerances']) {
            assert.deepStrictEqual(toleranceOwners(actual, field), toleranceOwners(bound, field))
        }
        assert.deepStrictEqual(
            bound.edges.map(({ geometryTransfer, ...edge }) => edge),
            original
        )
    })
}

test('shared planar reversal retains complete reference tessellation of neighboring spline surfaces', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const [bow, extended] of [
        [0.5, false],
        [0.25, true]
    ]) {
        const bytes = buildSplinePrism(bow, extended)
        const actual = await ReadStepFile(bytes, null)
        assert.equal(actual.success, true)
        assert.equal(actual.meshes[0].brep_faces.length, 6)
        assert.deepStrictEqual(actual, reference.ReadStepFile(bytes, null))
    }
})
