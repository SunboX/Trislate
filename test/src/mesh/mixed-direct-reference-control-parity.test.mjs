import { BsplineRefinementCandidates } from '../../../src/mesh/sampler/bspline/refinement/candidate-collection.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import {
    refineConstrainedBsplinePolygonInteriorUvsByDeflection
} from '../../../src/mesh/sampler/bspline/refinement/refinement-control-loop.mjs'

test('reference range control exhausts geometric saddle refinement beyond a perimeter-derived node cap', () => {
    const surface = {
        type: 'bspline_surface',
        sourceKind: 'direct',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 0],
                [1, 1, 1]
            ]
        ]
    }
    const boundaryUvs = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1]
    ]
    for (const linearDeflection of [0.001, 0.0005]) {
        const settings = { linearDeflection, minimumCurveLength: linearDeflection * 0.1, angularDeflection: 0.5 }
        const result = refineConstrainedBsplinePolygonInteriorUvsByDeflection(surface, boundaryUvs, [], settings, {
            targetInteriorCount: Infinity,
            allowPartial: true,
            triangulationMode: 'bowyer_watson',
            constraintMode: 'replay',
            preserveReplayTriangleOrder: true
        })
        assert.ok(result, 'The saddle must produce a triangulation')
        // Deflection-controlled Delaunay refinement inserts each complete candidate batch,
        // then stops when no geometric candidate remains (or after eleven passes).
        const remaining = BsplineRefinementCandidates.collectDeflectionRefinementCandidates(
            surface,
            boundaryUvs,
            result,
            linearDeflection,
            settings.minimumCurveLength,
            settings.angularDeflection * 2
        )
        assert.equal(remaining.length, 0, `Deflection ${linearDeflection} retains unresolved surface candidates`)
        assert.ok(result.iterationCandidateCounts.length <= 11, 'Reference deflection control retains the eleven-pass limit')
    }
})
