import { ControlNodeInsertion } from '../../../src/mesh/sampler/bspline/refinement/control-node-insertion.mjs'
import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { createRegisteredControlNodeTable } from '../../../src/mesh/sampler/bspline/refinement/refinement-control-loop.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const boundaries = [
    [[-0, 0], [3.9, 0], [3.9, 3.8], [0, 3.8]],
    [[0, -0], [4, 0], [4.3, 1.7], [3.8, 3.9], [-0.2, 3.6]]
]

for (const [boundaryIndex, boundary] of boundaries.entries()) {
    test(`retained control batches preserve retried IDs and reference element storage for frontier ${boundaryIndex}`, () => {
        const range = {
            rangeU: [-0.27, 4.5],
            rangeV: [-0.17, 4.1],
            deltaU: 0.13,
            deltaV: 0.19,
            gridStepU: 0.13 / 25.4,
            gridStepV: 0.19 / 25.4,
            circleCellCounts: [4, 5]
        }
        const links = boundary.map((unused, index) => [index, (index + 1) % boundary.length])
        const options = {
            constraintEdges: links,
            constraintBoundaryEdges: links,
            constraintEdgeOrderMode: 'stored',
            applyReplayFrontierAdjust: true,
            cleanupAtEnd: false,
            preserveReplayTriangleOrder: true,
            interiorInsertionOrder: 'sum',
            consumeReplayState: true
        }
        const fresh = () => ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(boundary, [], range, 'bowyer_watson', 'replay', options)
        const initial = fresh()
        const initialUvs = structuredClone(initial.nodeEvaluationUvs)
        const initialRaw = structuredClone(initial.positions)
        const table = createRegisteredControlNodeTable(initial, boundary.length, range, links, links, 'stored', {})
        assert.ok(table)
        let retained = initial
        let copied = fresh()
        const n = boundary.length
        for (const [uvs, ids] of [
            [[[1.2, 1.3], [2.1, 1.8], [1.2 + Number.EPSILON, 1.3], [-0, 0], [8.1, 7.3]], [n, n + 1, n, 0, n + 2]],
            [[[8.1, 7.3], [1.3, 2.7], [2.1, 1.8 - Number.EPSILON]], [n + 2, n + 3, n + 1]],
            [[], []]
        ]) {
            copied = ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(boundary, copied, uvs, range, 'replay', {
                ...options,
                registeredNodeIndices: ids,
                forceReplayFrontierAdjust: ids.length === 0
            })
            retained = table.insert(uvs, ids, retained, 'sum', true)
            for (const field of ['positions', 'nodeEvaluationUvs', 'computedScaledPositions', 'triangleOrders', 'indices', 'insertedUvs']) {
                assert.deepStrictEqual(retained[field], copied[field], field)
            }
            assert.deepStrictEqual([...retained.replayState.triangles], [...copied.replayState.triangles])
            assert.deepStrictEqual([...retained.replayState.links], [...copied.replayState.links])
            assert.deepStrictEqual([...retained.replayState.deletedLinkIds], [...copied.replayState.deletedLinkIds])
            assert.deepStrictEqual(retained.replayState.computedCircleSelection.cells, copied.replayState.computedCircleSelection.cells)
        }
        assert.deepStrictEqual(initial.nodeEvaluationUvs, initialUvs)
        assert.deepStrictEqual(initial.positions, initialRaw)
        retained.nodeEvaluationUvs[0][0] = 91
        assert.deepStrictEqual(initial.nodeEvaluationUvs, initialUvs)
    })
}


test('trimmed B-spline control registration preserves the stock mesh after a worker-shaped transfer', async () => {
    const stock = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const [bytes, linearUnit, scale] of [
        [buildConicTrimmedBsplineFixture({ reverse: true }), 'inch', 25.4],
        [buildMultiwireBsplineFixture({ rotate: true, reverseCurves: true, vInteriorKnot: 0.37 }), 'foot', 304.8]
    ]) {
        const settings = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.03 / scale, angularDeflection: 0.43 }
        const expected = stock.ReadStepFile(bytes, settings)
        assert.ok(expected.meshes[0].index.array.length > 0)
        assert.deepStrictEqual(await ReadStepFile(bytes, settings), expected)
        let postedJobs = 0
        const transferred = await ReadStepFile(bytes, settings, {
            parallelMesh: {
                async runMeshJobs(jobs, run) {
                    postedJobs += jobs.length
                    return Promise.all(jobs.map((job) => run(structuredClone(job))))
                }
            }
        })
        assert.ok(postedJobs > 0)
        assert.deepStrictEqual(transferred, expected)
    }
})
