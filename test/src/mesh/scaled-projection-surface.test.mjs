import assert from 'node:assert/strict'
import test from 'node:test'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import {
    resolveExtremaWorkspace,
    withExtremaWorkspaceCache
} from '../../../src/brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

/**
 * Retains a new support as a read-only STEP descriptor for the active transfer.
 * @param {object} source Descriptor whose controls and metadata remain unchanged until publication.
 * @returns {object} Operation-owned source support.
 */
function transfer(source) {
    return StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => source)
}

/**
 * Acquires a distinguishable grid for the same pair of parameter axes.
 * @param {object} support Working-unit projection support.
 * @returns {object} Workspace whose identity tracks cache hits.
 */
function grid(support) {
    return resolveExtremaWorkspace(support, [0, 1], [0, 1], () => ({}))
}

test('analytic projections share private converted poles and exact extrema grids while retaining independent active adaptors', () => {
    StepGeometryScope.withScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() =>
            withExtremaWorkspaceCache(() => {
                const source = transfer({ controlPoints: [[[1, -0, 2]]], placement: [1, 0, 0, 0] })
                const first = BsplinePcurveWalk.resolveScaledProjectionSurface(source, 25.4, true)
                const second = BsplinePcurveWalk.resolveScaledProjectionSurface(source, 25.4, true)
                const shared = BsplinePcurveWalk.resolveScaledProjectionSurface(source, 25.4)
                assert.notEqual(first, second)
                assert.notEqual(first, shared)
                assert.ok(Object.isFrozen(first))
                assert.deepEqual(first.controlPoints, [[[25.4, -0, 50.8]]])
                assert.deepEqual(source.controlPoints, [[[1, -0, 2]]])
                assert.equal(first.controlPoints, second.controlPoints)
                assert.equal(first.controlPoints, shared.controlPoints)
                withBsplineSurfaceEvaluationContext(first, (active) => {
                    withBsplineSurfaceEvaluationContext(second, (other) => assert.notEqual(active, other))
                })
                const workspace = grid(first)
                assert.equal(grid(second), workspace)
                assert.equal(grid(shared), workspace)
                const reference = BsplinePcurveWalk.resolveScaledProjectionSurface(source, 1, true)
                assert.notEqual(reference, source)
                assert.equal(reference.controlPoints, source.controlPoints)
                assert.equal(grid(reference), grid(source))
                assert.notEqual(grid(reference), workspace)
                const adjacent = BsplinePcurveWalk.resolveScaledProjectionSurface(source, 1 + Number.EPSILON, true)
                assert.equal(adjacent.controlPoints[0][0][0], 1 + Number.EPSILON)
                assert.notEqual(grid(adjacent), grid(reference))
                const moved = transfer({ ...source, placement: [1, 0, 0, 1] })
                assert.notEqual(grid(BsplinePcurveWalk.resolveScaledProjectionSurface(moved, 25.4, true)), workspace)
                const hidden = transfer(Object.defineProperty({ ...source }, 'period', { value: 3 }))
                assert.notEqual(grid(BsplinePcurveWalk.resolveScaledProjectionSurface(hidden, 25.4, true)), workspace)
                const zero = transfer({ ...source, controlPoints: [[[1, 0, 2]]] })
                assert.notEqual(grid(BsplinePcurveWalk.resolveScaledProjectionSurface(zero, 25.4, true)), workspace)
            })
        )
    )
})

test('foreign, uncacheable, suspended and exposed analytic supports always convert afresh', () => {
    StepGeometryScope.withScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            const source = { controlPoints: [[[1, 2, 3]]] }
            const foreign = BsplinePcurveWalk.resolveScaledProjectionSurface(source, 2, true)
            foreign.controlPoints[0][0][0] = 45
            assert.equal(BsplinePcurveWalk.resolveScaledProjectionSurface(source, 2, true).controlPoints[0][0][0], 2)
            let reads = 0
            const dynamic = transfer(Object.defineProperty({ ...source }, 'offset', { enumerable: true, get: () => ++reads }))
            assert.equal(BsplinePcurveWalk.resolveScaledProjectionSurface(dynamic, 2, true).offset, 1)
            assert.equal(BsplinePcurveWalk.resolveScaledProjectionSurface(dynamic, 2, true).offset, 2)
            const owned = transfer(source)
            const first = BsplinePcurveWalk.resolveScaledProjectionSurface(owned, 2, true)
            StepMeshingScope.withoutPrivateStepMeshingInputs(() => {
                const suspended = BsplinePcurveWalk.resolveScaledProjectionSurface(owned, 2, true)
                assert.notEqual(suspended.controlPoints, first.controlPoints)
            })
            StepMeshingScope.exposeGeometry()
            owned.controlPoints[0][0][0] = 3
            assert.equal(BsplinePcurveWalk.resolveScaledProjectionSurface(owned, 2, true).controlPoints[0][0][0], 6)
            assert.equal(first.controlPoints[0][0][0], 2)
        })
    )
})
