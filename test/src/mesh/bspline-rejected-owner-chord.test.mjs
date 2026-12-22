import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {},
    printErr: () => {}
})

/**
 * Creates a quadratic trim with changing direction on a nonperiodic polynomial patch.
 * @param {number} scale Working units per model unit.
 * @returns {{curve: object, surface: object}} Numeric descriptors accepted by both projectors.
 */
function geometry(scale) {
    return {
        surface: {
            type: 'bspline_surface',
            uDegree: 2,
            vDegree: 2,
            uDomain: [0, 1],
            vDomain: [0, 1],
            uKnots: [0, 1],
            vKnots: [0, 1],
            uMultiplicities: [3, 3],
            vMultiplicities: [3, 3],
            uKnotVector: [0, 0, 0, 1, 1, 1],
            vKnotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: Array.from({ length: 3 }, (_, u) =>
                Array.from({ length: 3 }, (_, v) =>
                    [u / 2, v / 2, (u === 2 ? 0.125 : 0) + (v === 2 ? 0.25 : 0)].map((value) => value * scale)
                )
            )
        },
        curve: {
            type: 'bspline_curve',
            degree: 2,
            domain: [0, 1],
            knots: [0, 1],
            multiplicities: [3, 3],
            knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: [
                [0, 0, 0],
                [0.59, 0.5, 0],
                [1, 1, 0.375]
            ].map((point) => point.map((value) => value * scale))
        }
    }
}

for (const scale of [1, 25.4]) {
    test(`private B-spline owners keep the reference rejected chord and independent projected fits at scale ${scale}`, async (context) => {
        const { curve, surface } = geometry(1)
        const parameters = [0, 0.13, 0.79, 1]
        const expected = (await reference).TraceBSplineSurfaceNewton({
            ...geometry(scale),
            point: [0, 0, 0],
            seedUv: [0, 0],
            precision: 1e-7,
            parameters
        })
        assert.equal(expected.success, true)
        assert.equal(expected.degree, 3)
        const gate = context.mock.method(PcurveEvaluation, 'shouldUseEndpointLinePcurve')
        const edge = {
            curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
            start: curve.controlPoints[0],
            end: curve.controlPoints.at(-1),
            transferredParameterRange: [0, 1]
        }
        const options = {
            lengthUnitScale: scale,
            repairPrecision: 1e-7 / scale,
            workingRepairPrecision: 1e-7,
            modelPrecision: 0.001
        }
        withMeshEvaluationScope(
            () =>
                StepMeshingScope.withPrivateStepMeshingInputs(() => {
                    StepGeometryScope.resolveDescriptor('curve', { linkedArgs: retainLinkedStepArguments([]) }, () => curve)
                    StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => surface)
                    for (const forward of [true, false]) {
                        const actual = PcurveEvaluation.resolveOwnerEvaluation(
                            { ...edge, curveMatchesEdgeOrientation: forward },
                            curve,
                            surface,
                            options
                        )
                        assert.equal(actual.pcurve.degree, expected.degree)
                        assert.deepEqual(parameters.map(actual.evaluateUv), expected.uvs)
                        assert.deepEqual(
                            actual.pcurve.controlPoints.map((point) => point.slice(0, 2)),
                            expected.poles
                        )
                        assert.deepEqual([...new Set(actual.pcurve.knotVector)], expected.knots)
                        actual.pcurve.controlPoints[0][0] = 42
                        actual.pcurve.endpointLineProjectionState.probes[0][0] = 42
                    }
                    const inferred = PcurveEvaluation.resolveOwnerEvaluation(
                        { ...edge, transferredParameterRange: null },
                        curve,
                        surface,
                        options
                    )
                    assert.deepEqual(parameters.map(inferred.evaluateUv), expected.uvs)
                    assert.equal(gate.mock.callCount(), 0)
                    // The interval differs from the basis by less than the trim adaptor's tolerance.
                    // The owner's distinct line fitting interval must still be checked in full.
                    const shifted = { ...edge, transferredParameterRange: [Number.MIN_VALUE, 1] }
                    PcurveEvaluation.resolveOwnerEvaluation(shifted, curve, surface, options)
                    assert.equal(gate.mock.callCount(), 1)
                    PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, { ...options, onNewtonTrace: () => {} })
                    assert.equal(gate.mock.callCount(), 2)
                    StepMeshingScope.exposeGeometry()
                    const exposed = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, options)
                    assert.deepEqual(parameters.map(exposed.evaluateUv), expected.uvs)
                    assert.equal(gate.mock.callCount(), 3)
                }),
            scale
        )
    })
}
