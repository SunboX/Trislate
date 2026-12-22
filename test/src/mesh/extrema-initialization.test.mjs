import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Consumes diagnostic output from the reference parity oracle.
 * @param {string} _line Reference stdout or stderr line.
 * @returns {void}
 */
function discardReferenceOutput(_line) {}

const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: discardReferenceOutput, printErr: discardReferenceOutput
})

/**
 * Builds an asymmetric curved patch, optionally with nonunit weights or a collapsed first boundary.
 * @param {boolean} rational Whether to use homogeneous control points.
 * @param {boolean} collapsed Whether the first U boundary has zero tangent.
 * @returns {object} Open quadratic STEP support with an interior U knot.
 */
function supportFor(rational, collapsed) {
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnots: [0, 0.45, 1],
        vKnots: [0, 1],
        uMultiplicities: [3, 1, 3],
        vMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 0.45, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        controlPoints: Array.from({ length: 4 }, (_, u) =>
            Array.from({ length: 3 }, (_, v) =>
                collapsed && u === 0 ? [0, 0, 0] : [u + 0.05 * v, v + 0.04 * u, 0.16 * u * v - 0.08 * v * v]
            )
        )
    }
    if (rational) {
        surface.weights = [[1, 1.05, 1], [1.1, 0.9, 1.15], [1, 1.2, 1], [0.95, 1.05, 1]]
    }
    return surface
}

test('reusing a surface extrema search across new targets matches projection with fresh adaptors', async () => {
    const referenceBuild = await referencePromise
    const targets = [[0.6, 0.7, 0.23], [2.1, 1.5, -0.03], [1.4, 0.4, 0.17]]
    for (const [rational, collapsed] of [[false, false], [true, false], [false, true]]) {
        const source = supportFor(rational, collapsed)
        const expected = targets.map((point) => {
            const result = referenceBuild.TraceBSplineSurfaceNewton({ surface: source, point, seedUv: [0.5, 0.5], precision: 1e-7, traceValueOfUv: true })
            assert.equal(result.success, true)
            return result.solutionUv
        })
        StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
            const entity = { linkedArgs: retainLinkedStepArguments([]) }
            const support = StepGeometryScope.resolveDescriptor('surface', entity, () => source)
            const state = StepMeshingScope.getUnobservedGeometryState(support)
            for (const index of [0, 2, 1, 0]) {
                assert.deepEqual(BsplineSurfaceProjection.projectPointToSurface(support, targets[index], null, { precision: 1e-7 }), expected[index])
            }
            assert.ok(state.extremaParameters)
            const full = [[0, 1], [0, 1]]
            const trimmed = [[0.2, 0.85], [0.1, 0.95]]
            for (const bounds of [full, trimmed, full]) {
                const reference = BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(structuredClone(support), targets[0], { bounds })
                const found = withBsplineSurfaceEvaluationContext(support, () =>
                    BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(support, targets[0], { bounds })
                )
                assert.deepEqual(found, reference)
            }
            StepMeshingScope.exposeGeometry()
            support.controlPoints[1][1][2] += 0.03
            const changed = BsplineSurfaceProjection.projectPointToSurface(structuredClone(support), targets[0], null, { precision: 1e-7 })
            assert.deepEqual(BsplineSurfaceProjection.projectPointToSurface(support, targets[0], null, { precision: 1e-7 }), changed)
        }))
    }
})
