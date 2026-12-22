import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { BsplineRefinementCandidates } from '../../../src/mesh/sampler/bspline/refinement/candidate-collection.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../../../src/index.mjs'
import { readInteriorNodeEvaluationOrigins } from '../../../src/mesh/sampler/bspline/polygons/interior-node-allocation.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

for (const candidate of [[2, 2], [1, 1], [1, 2]]) {
    test(`retries an inactive registered control node at ${candidate} using its original allocation`, () => {
        const boundary = [[0, 0], [4, 0], [4, 4], [0, 4]]
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, [], {
            constraintMode: 'replay',
            cleanupAtEnd: false
        })
        // An unsuccessful Watson insertion leaves the free node registered but unreferenced.
        // Delaunay node insertion submits that same node ID on retry.
        const registeredIndex = triangulation.positions.length
        triangulation.positions.push(candidate.slice())
        const retried = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, triangulation, [candidate], {
            constraintMode: 'replay',
            cleanupAtEnd: false,
            applyReplayFrontierAdjust: false,
            collectReplayOutcomes: true
        })

        assert.equal(retried.positions.length, triangulation.positions.length, 'Retry must not allocate a duplicate free node')
        assert.ok(retried.indices.includes(registeredIndex), 'Retry must insert the previously inactive allocation')
        assert.deepEqual(retried.replayOutcomes, [{ pointIndex: registeredIndex, uv: candidate, outcome: 'inserted' }])
        assert.equal(retried.indices.length / 3, 4)
        assert.deepEqual(triangulation.indices, [3, 0, 1, 3, 1, 2], 'Retry must preserve its input graph')
    })
}

for (const interiorInsertionOrder of ['source', 'sum']) {
    test(`keeps first registered UV and retries repeated IDs in ${interiorInsertionOrder} order`, () => {
        const boundary = [[0, 0], [4, 0], [4, 4], [0, 4]]
        const base = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, [], { constraintMode: 'replay', cleanupAtEnd: false })
        base.positions.push([2, 2])
        const options = {
            constraintMode: 'replay',
            cleanupAtEnd: false,
            applyReplayFrontierAdjust: false,
            collectReplayOutcomes: true,
            interiorInsertionOrder
        }
        const storedUvs = [[2, 2], [1, 2], [2, 2]]
        // Source and normalized UV bases can differ by one spacing. The face
        // Mesh vertex index returned ID 4 twice, first inactive and then already active.
        const reconstructedUvs = [[2 + 2 * Number.EPSILON, 2], [1, 2], [2 - Number.EPSILON, 2]]
        const expected = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, base, storedUvs, options)
        const actual = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, base, reconstructedUvs, {
            ...options,
            registeredNodeIndices: [4, 5, 4]
        })
        assert.deepEqual(actual.positions, [...base.positions, [1, 2]])
        assert.deepEqual(actual.replayOutcomes, expected.replayOutcomes)
        assert.equal(actual.replayOutcomes.filter((entry) => entry.pointIndex === 4).length, 2)
        assert.deepEqual(actual.indices, expected.indices)
        assert.deepEqual(actual.triangleOrders, expected.triangleOrders)
        assert.deepEqual(readInteriorNodeEvaluationOrigins(actual.positions), [0, 1, 2, 3, 4, 6])
    })
}

test('placed B-spline patches preserve complete control triangulations in centimeter output', async () => {
    const data = buildRepeatedStepInstanceFixture(buildMultiwireBsplineFixture({ height: 3.2, vInteriorKnot: 0.5 }), [
        { origin: [13, -2, 1], xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
        { origin: [-6, 8, 3], xAxis: [1, 0, 0], zAxis: [0, 0, 1] }
    ])
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    const parameters = {
        linearUnit: 'centimeter',
        linearDeflectionType: 'absolute_value',
        linearDeflection: 0.01,
        angularDeflection: 0.25
    }
    const expected = reference.ReadStepFile(data, parameters)
    const actual = await ReadStepFile(data, parameters)
    // Keep the assembly placement and transferred units. Both change binary64
    // range normalization compared with remeshing the extracted face on its own.
    assert.equal(expected.meshes.length, 2)
    assert.deepEqual(actual, expected)
})

test('generates triangle centers and a shared-link midpoint before the trimmed face classifies the batch', () => {
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: [[[0, 0, 0], [0, 2, 0]], [[2, 0, 0], [2, 2, 2]]]
    }
    const boundary = [[0, 0], [1, 0], [1, 1], [0, 1]]
    const decisions = []
    const candidates = BsplineRefinementCandidates.collectDeflectionRefinementCandidates(
        surface, boundary, { positions: boundary, indices: [0, 1, 2, 0, 2, 3] }, 0.0001, 0.1, 0.2, decisions, 1, null,
        { deferNodeRegistration: true, domainContainsUv: () => assert.fail('Classification must wait for node insertion') }
    )
    assert.deepEqual(candidates, [[2 / 3, 1 / 3], [0.5, 0.5], [1 / 3, 2 / 3]])
    assert.deepEqual(decisions.map((decision) => decision.source), ['triangle_center', 'link_midpoint_deflection', 'triangle_center'])
})
