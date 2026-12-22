import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { BsplinePrecontrol } from '../../../src/mesh/sampler/bspline/refinement/precontrol-and-scale.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { ExtrusionPolygonBoundary } from '../../../src/mesh/sampler/extrusion/boundaries/complex-polygon/complex-polygon-boundary.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePromise = require(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

test('minimum-size circle queries use the reference working metric for retained and reconstructed node coordinates', async () => {
    const reference = await referencePromise
    for (const offset of [
        [0, 0],
        [0.37, -0.23]
    ]) {
        for (const referenceDelta of [
            [0.01, 1],
            [1, 0.01],
            [1, 1]
        ]) {
            for (const documentDelta of [
                [1, 1],
                [2, 0.5]
            ]) {
                for (const uv of [
                    [2, 0.5],
                    [0.5, 2],
                    [0.25, 0.25],
                    [2, 2]
                ]) {
                    for (const retained of [false, true]) {
                        const positions = [
                            [0, 0],
                            [1, 0],
                            [0, 1],
                            [3, 3]
                        ].map((point) => point.map((value, axis) => value + offset[axis]))
                        const rangeScale = {
                            rangeU: [offset[0], offset[0] + 3],
                            rangeV: [offset[1], offset[1] + 3],
                            deltaU: documentDelta[0],
                            deltaV: documentDelta[1],
                            gridStepU: referenceDelta[0],
                            gridStepV: referenceDelta[1]
                        }
                        const computedScaledPositions = positions.map((point) =>
                            point.map((value, axis) => (value - offset[axis]) / referenceDelta[axis])
                        )
                        const query = uv.map((value, axis) => value + offset[axis])
                        const point = query.map((value, axis) => (value - offset[axis]) / referenceDelta[axis])
                        const circle = reference.TraceDelaunayCircumcircle(computedScaledPositions.slice(0, 3))
                        assert.equal(circle.success, true)
                        const dx = point[0] - circle.center[0]
                        const dy = point[1] - circle.center[1]
                        const expected = dx * dx + dy * dy <= circle.radiusSquared
                        const triangulation = {
                            positions,
                            rangeScale,
                            scaledPositions: positions.map((value) =>
                                value.map((coordinate, axis) => (coordinate - offset[axis]) / documentDelta[axis])
                            ),
                            indices: [0, 1, 2],
                            ...(retained ? { computedScaledPositions } : {})
                        }
                        const evaluations = [
                            { position: [0, 0, 0.01] },
                            { position: [10, 10, 10] },
                            { position: [20, 20, 20] },
                            { position: [30, 30, 30] }
                        ]
                        assert.equal(
                            BsplinePrecontrol.rejectCandidateByMinSize(query, [0, 0, 0], triangulation, evaluations, 0.01),
                            expected,
                            JSON.stringify({ offset, referenceDelta, documentDelta, uv, retained })
                        )
                    }
                }
            }
        }
    }
})

test('extrusion parameter ranges apply reference overlap clipping and strict periodic span limits', async () => {
    const reference = await referencePromise
    for (const periodic of [false, true]) {
        for (const closed of [false, true]) {
            const end = periodic ? 2 * Math.PI : 1
            for (const rangeU of [
                [0, end],
                [0, end + Number.EPSILON * 4],
                [-Number.EPSILON * 4, end],
                [-0.2, end + 0.3],
                [0.1, end - 0.1],
                [-2, -1],
                [end + 1, end + 2],
                [end, 2 * end + 0.1]
            ]) {
                const input = { periodic, closed, rangeU, rangeV: [0, 1] }
                const expected = reference.TraceDefaultRangeSplitterRange(input)
                assert.equal(expected.success, true)
                const surface = {
                    type: 'linear_extrusion',
                    basisCurve: { type: 'bspline_curve', domain: expected.domainU, periodic: expected.periodicU }
                }
                const loop = rangeU.map((u, index) => ({ uv: [u, index] }))
                const actual = ExtrusionPolygonBoundary.resolveParamRange(loop, surface)
                assert.deepEqual([actual.uMin, actual.uMax], expected.rangeU, JSON.stringify(input))
                assert.deepEqual([actual.vMin, actual.vMax], input.rangeV)
            }
        }
    }
})

test('minimum-size queries follow a forked replay domain and ignore a selector from a different graph', () => {
    const boundary = [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10]
    ]
    const center = [3, 4]
    const parent = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, [], {
        constraintMode: 'replay',
        boundaryInsertionOrder: 'sum'
    })
    const child = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, parent, [center], {
        constraintMode: 'replay',
        cleanupAtEnd: false
    })
    const compacted = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, child, [[6, 7]], {
        constraintMode: 'replay'
    })
    /**
     * Uses the same registered XYZ for the live and flat minimum-distance oracles.
     * @param {{positions:number[][]}} mesh Active triangulation.
     * @param {object|null} graph Replay state or null for direct coordinate comparisons.
     * @returns {boolean} Whether the center is closer than the minimum spacing.
     */
    function rejects(mesh, graph) {
        const evaluations = mesh.positions.map(([u, v]) => ({ position: [u, v, 0] }))
        return BsplinePrecontrol.rejectCandidateByMinSize(center, [...center, 0], mesh, evaluations, 1e-4, graph)
    }
    assert.notEqual(child.replayState, parent.replayState)
    assert.equal(rejects(parent, parent.replayState), false)
    assert.equal(rejects(child, child.replayState), true)
    assert.equal(rejects(child, null), true)
    assert.equal(rejects(parent, child.replayState), false)
    assert.equal(rejects(child, parent.replayState), true)
    assert.equal(rejects(compacted, child.replayState), true)
    assert.equal(rejects(parent, parent.replayState), false)
})

test('an absent extrusion wire cannot fabricate an interior parameter grid', () => {
    const surface = {
        type: 'linear_extrusion',
        basisCurve: {
            type: 'bspline_curve',
            degree: 3,
            domain: [0, 1],
            controlPoints: [
                [0, 0, 0],
                [1, 0, 0],
                [2, 0, 0],
                [3, 0, 0]
            ],
            knotVector: [0, 0, 0, 0, 1, 1, 1, 1]
        }
    }
    assert.deepEqual(ExtrusionPolygonBoundary.resolveParamSets(surface, { bounds: [{ edges: [] }] }, {}, []), { uParams: [], vParams: [] })
})

for (const [shape, bytes] of [
    ['elliptic notch', buildPeriodicNotchedExtrusionFixture()],
    ['rational rails', buildBsplineExtrusionWireFixture({ rational: true }).bytes]
]) {
    test(`working mesh predicates retain complete raw geometry in a scaled import of ${shape}`, { timeout: 60000 }, async () => {
        const parameters = { linearUnit: 'meter' }
        const reference = await require(REFERENCE_MODULE)()
        const expected = reference.ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true }).equal, true)
    })
}
