import assert from 'node:assert/strict'
import test from 'node:test'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection as refine } from '../../../src/mesh/sampler/bspline/refinement/refinement-control-loop.mjs'

/** Creates a curved polynomial or rational tensor patch with a generic rectangular boundary. */
function patch(rational) {
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 0, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        controlPoints: Array.from({ length: 3 }, (_, u) => Array.from({ length: 3 }, (_, v) => [u / 2, v / 2, u * v * 0.13])),
        weights: rational
            ? [
                  [1, 1.2, 1],
                  [1.1, 1, 0.9],
                  [1, 1.3, 1]
              ]
            : null
    }
}

for (const rational of [false, true]) {
    test(`disabling trace snapshots preserves every live mesh and candidate value, rational=${rational}`, () => {
        const boundary = [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1]
        ]
        const options = {
            targetInteriorCount: Infinity,
            allowPartial: true,
            triangulationMode: 'bowyer_watson',
            constraintMode: 'replay',
            preserveReplayTriangleOrder: true,
            controlCleanupAtEnd: false
        }
        /** Runs the same reference control algorithm with independently selected trace ownership. */
        const run = (extra = {}) =>
            refine(
                patch(rational),
                boundary,
                [
                    [0.3, 0.4],
                    [0.7, 0.6]
                ],
                {
                    linearDeflection: 0.01,
                    angularDeflection: 0.4,
                    minimumCurveLength: 0.001
                },
                { ...options, ...extra }
            )
        const traced = run()
        const uncached = run({ cacheControlNodeEvaluations: false })
        assert.deepEqual(traced, uncached)
        const ordinary = run({ collectDiagnostics: false })
        assert.ok(traced.controlNodeDecisions.length > 0)
        assert.ok(traced.controlIterationTriangulations.length > 0)
        assert.equal(ordinary.controlNodeDecisions, null)
        assert.deepEqual(ordinary.controlIterationTriangulations, [])
        assert.equal(ordinary.preControlPositions, undefined)
        for (const name of [
            'positions',
            'nodeEvaluationUvs',
            'indices',
            'interiorUvs',
            'preControlInteriorUvs',
            'insertedInteriorUvs',
            'iterationCandidateCounts',
            'rangeScale'
        ]) {
            assert.deepEqual(ordinary[name], traced[name], name)
        }
        const forced = run({ collectDiagnostics: false, debugControlReplayOutcomes: true })
        assert.deepEqual(forced.controlNodeDecisions, traced.controlNodeDecisions)
        assert.deepEqual(forced.preControlPositions, traced.preControlPositions)
        const snapshots = structuredClone(traced.controlIterationTriangulations)
        traced.positions[0][0] = 789
        assert.deepEqual(traced.controlIterationTriangulations, snapshots)
        for (const iteration of traced.controlIterationTriangulations) {
            assert.notEqual(iteration.positions, traced.positions)
            assert.notEqual(iteration.positions[0], traced.positions[0])
        }
        traced.preControlPositions[0][0] = 123
        traced.controlIterationTriangulations[0].positions[0][0] = 456
        assert.deepEqual(run({ collectDiagnostics: false }).positions, ordinary.positions)
    })
}
