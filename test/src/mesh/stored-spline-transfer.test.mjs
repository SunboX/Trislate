import assert from 'node:assert/strict'
import test from 'node:test'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { buildStoredPcurveEvaluation } from '../../../src/mesh/sampler/pcurves/stored/boundary.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { StoredPcurveParameters } from '../../../src/mesh/sampler/pcurves/stored/parameters.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

/**
 * Builds a straight 3D curve and its rational B-spline PCURVE through a private STEP record.
 * @returns {object} Oriented occurrence whose trim and vertices can be changed independently.
 */
function makeEdge() {
    const start = [0, 0, 0]
    const end = [1, 0, 0]
    const points = [start, end].map((point) => ({ name: 'CARTESIAN_POINT', linkedArgs: ['', point.slice()] }))
    const poles = [start, end].map((point) => ({ name: 'CARTESIAN_POINT', linkedArgs: ['', point.slice(0, 2)] }))
    const curve = { name: 'POLYLINE', linkedArgs: retainLinkedStepArguments(['', points]) }
    const parts = [
        { name: 'B_SPLINE_CURVE', linkedArgs: [1, poles] },
        {
            name: 'B_SPLINE_CURVE_WITH_KNOTS',
            linkedArgs: [
                [2, 2],
                [0, 1]
            ]
        },
        { name: 'RATIONAL_B_SPLINE_CURVE', linkedArgs: [[2, 2]] }
    ]
    const spline = { type: 'complex_entity', linkedArgs: retainLinkedStepArguments(parts) }
    return { start, end, curve, pcurve: { curve: spline }, curveMatchesEdgeOrientation: true, transferredParameterRange: [0, 1] }
}

/**
 * Constructs a bilinear support in the XY plane of the given height.
 * @param {number} [z=0] Normal offset in document units.
 * @returns {object} Transfer-owned B-spline support.
 */
function makeSupport(z = 0) {
    return StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [
                [0, 0, z],
                [0, 1, z]
            ],
            [
                [1, 0, z],
                [1, 1, z]
            ]
        ]
    }))
}

test('repeated stored spline transfers keep independent knots, rational poles, limits and evaluator arrays', (context) => {
    const orientation = context.mock.method(StoredPcurveParameters, 'resolvePcurveDomainInEdgeOrder')
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() => {
            const edge = makeEdge()
            const surface = makeSupport()
            const first = buildStoredPcurveEvaluation(edge, surface)
            const expected = structuredClone(first.pcurve)
            const uv = first.evaluateUv(0.375)
            first.pcurve.controlPoints[0][0] = 4
            first.pcurve.weights[0] = 6
            first.pcurve.knotVector[0] = -1
            first.pcurve.domain[0] = -1
            first.pcurve.edgeDomain[0] = -1

            const next = buildStoredPcurveEvaluation(edge, StepGeometryScope.copyForIndependentEvaluation(surface))
            assert.deepEqual(next.pcurve, expected)
            assert.deepEqual(next.evaluateUv(0.375), uv)
            assert.equal(orientation.mock.callCount(), 1)
            edge.transferredParameterRange[0] = 0.25
            const trimmed = buildStoredPcurveEvaluation(edge, surface)
            assert.equal(trimmed.pcurve.edgeDomain[0], 0.25)
            assert.equal(orientation.mock.callCount(), 2)
            edge.start[0] = -0
            buildStoredPcurveEvaluation(edge, surface)
            assert.equal(orientation.mock.callCount(), 3)
        })
    )
})

test('the same 2D curve is rechecked on a displaced support or after a precision or scope change', () => {
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() => {
            const edge = makeEdge()
            const offset = makeSupport(0.0001)
            const settings = { modelPrecision: 1e-6 }
            assert.ok(buildStoredPcurveEvaluation(edge, makeSupport(), settings))
            assert.equal(buildStoredPcurveEvaluation(edge, offset, settings), null)
            assert.equal(buildStoredPcurveEvaluation(edge, offset, settings), null)
            settings.modelPrecision = 1e-3
            assert.ok(buildStoredPcurveEvaluation(edge, offset, settings))
            StepMeshingScope.exposeGeometry()
            offset.controlPoints[0][0][2] = 1
            assert.equal(buildStoredPcurveEvaluation(edge, offset, settings), null)
        })
    )
})

test('edge validation remeasures the retained 2D curve when the working units change independently', (context) => {
    const measure = context.mock.method(PcurveCache, 'measureTransferredStoredPcurve')
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() => {
            const edge = makeEdge()
            const surface = makeSupport()
            const settings = { lengthUnitScale: 1, workingLengthScale: 1 }
            assert.ok(buildStoredPcurveEvaluation(edge, surface, settings))
            assert.ok(buildStoredPcurveEvaluation(edge, surface, settings))
            assert.equal(measure.mock.callCount(), 1)
            settings.workingLengthScale = 25.4
            assert.ok(buildStoredPcurveEvaluation(edge, surface, settings))
            assert.equal(measure.mock.callCount(), 2)
        })
    )
})
