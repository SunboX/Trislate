import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { WorkingTangentialCurve } from '../../../src/mesh/sampler/bspline/rails/working-tangential-curve-evaluation.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import { EllipseSampleParameters } from '../../../src/mesh/sampler/sampling/ellipse-sample-parameters.mjs'
import { AnalyticCurveTessellation } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const settings = { linearDeflection: 0.008, angularDeflection: 0.38, minimumCurveLength: 0.001, lengthUnitScale: 1 }

/**
 * Runs a synchronous check with the private, read-only descriptor of a transferred STEP ellipse.
 * @param {function(object): void} check Receives the linked conic in document units.
 * @returns {void}
 */
function withEllipse(check) {
    const entities = StepEntityLinker.link(
        parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.7,-1.3,1.9));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=ELLIPSE('',#4,3.8,1.4);
        ENDSEC;END-ISO-10303-21;`)
    ).entities
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() => check(AnalyticGeometry.describeCurve(entities.get(5))))
    )
}

test('shared ellipses retain only an identical trim, deflection walk and location', (t) => {
    const evaluations = t.mock.method(AnalyticGeometry, 'evaluateEllipsePoint')
    withEllipse((ellipse) => {
        const transform = [
            [0, -1, 0, 0.3],
            [1, 0, 0, 1.7],
            [0, 0, 1, -3],
            [0, 0, 0, 1]
        ]
        for (const [first, last, budget] of [
            [0.1, 4.7, settings],
            [4.7, 0.1, settings],
            [-0, 4.7, settings],
            [0, 4.7, settings],
            [0, 4.7, { ...settings, angularDeflection: 0.1 }],
            [0, 4.7, { ...settings, linearDeflection: settings.linearDeflection / 3 }],
            [0, 4.7, { ...settings, minimumCurveLength: 0.5 }],
            [0, 4.7, { ...settings, lengthUnitScale: 25.4 }],
            [0, 4.7, { ...settings, lengthUnitScale: 25.4, supportTransform: transform }],
            [0, 4.7, { ...settings, lengthUnitScale: 25.4, workingSurfaceTransform: transform }]
        ]) {
            const expected = StepMeshingScope.withoutPrivateStepMeshingInputs(() =>
                AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(ellipse, first, last, budget)
            )
            evaluations.mock.resetCalls()
            const original = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(ellipse, first, last, budget)
            assert.ok(evaluations.mock.callCount() > 0)
            assert.deepEqual(original, expected)
            // UV deflection refinement can modify one owner's copy of the initial polygon.
            original.fill(99)
            evaluations.mock.resetCalls()
            const reused = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(ellipse, first, last, budget)
            assert.equal(evaluations.mock.callCount(), 0)
            assert.deepEqual(reused, expected)
        }
    })
})

test('observer and caller-owned ellipses cannot reuse a private polygon', (t) => {
    const evaluations = t.mock.method(AnalyticGeometry, 'evaluateEllipsePoint')
    withEllipse((ellipse) => {
        const first = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(ellipse, 0, 3, settings)
        const foreign = structuredClone(ellipse)
        assert.deepEqual(AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(foreign, 0, 3, settings), first)
        foreign.minorRadius /= 2
        assert.notDeepEqual(AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(foreign, 0, 3, settings), first)
        StepMeshingScope.exposeGeometry()
        evaluations.mock.resetCalls()
        assert.deepEqual(AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(ellipse, 0, 3, settings), first)
        assert.ok(evaluations.mock.callCount() > 0)
    })
})

test('private ellipse samples keep transferred coordinates and parameters only while valid', () => {
    let point
    let descriptor
    withEllipse((ellipse) => {
        descriptor = ellipse
        const edge = {
            start: AnalyticGeometry.evaluateEllipsePoint(ellipse, 0.2),
            end: AnalyticGeometry.evaluateEllipsePoint(ellipse, 2.4),
            curveMatchesEdgeOrientation: true
        }
        for (const lengthUnitScale of [1, 25.4]) {
            const samples = AnalyticCurveTessellation.sampleEllipseWithTangentialDeflection(edge, ellipse, {
                ...settings,
                lengthUnitScale
            })
            assert.equal(samples[0], edge.start)
            assert.equal(samples.at(-1), edge.end)
            point = samples[1]
            const parameter = EllipseSampleParameters.getRetainedParameter(point, ellipse)
            assert.ok(Number.isFinite(parameter))
            assert.deepEqual(point, AnalyticGeometry.evaluateEllipsePoint(ellipse, parameter))
            const working = {
                ...ellipse,
                origin: ellipse.origin.map((value) => value * lengthUnitScale),
                majorRadius: ellipse.majorRadius * lengthUnitScale,
                minorRadius: ellipse.minorRadius * lengthUnitScale
            }
            assert.deepEqual(WorkingPoint.read(point, lengthUnitScale), AnalyticGeometry.evaluateEllipsePoint(working, parameter))
            const copy = EllipseSampleParameters.copyRetainedParameter(point, point.slice())
            copy[0] += 1
            assert.equal(EllipseSampleParameters.getRetainedParameter(copy, ellipse), null)
            assert.equal(EllipseSampleParameters.getRetainedParameter(point, ellipse), parameter)
        }
    })
    assert.equal(EllipseSampleParameters.getRetainedParameter(point, descriptor), null)
})

test('unplaced ellipse derivatives agree with the reference step estimates during curve sampling', async () => {
    const modulePath = REFERENCE_DIAGNOSTIC_MODULE
    const referenceBuild = await createRequire(import.meta.url)(modulePath)({ print: () => {}, printErr: () => {} })
    for (const rotated of [false, true]) {
        const bytes = buildSeparateCircularCylinderFixture({
            rotated,
            firstAngle: 0,
            secondAngle: 0.37,
            secondRailTilt: 0.73,
            secondRailPhase: 0.17
        })
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        // The circular cylinder's upper rail is edge #31, trimmed from ellipse #24.
        const ellipse = AnalyticGeometry.describeCurve(linked.entities.get(24))
        const local = WorkingTangentialCurve.buildLocalEllipseEvaluation(ellipse)
        const reference = referenceBuild.ReadStepFileWithTrace(bytes, null, { faceIds: [12], edgeIds: [31], recordOriginalMeshingPass: true })
        assert.equal(reference.success, true)
        const estimates = reference.trace.edges.filter((edge) => edge.edgeId === 31).flatMap((edge) => edge.stepEstimates)
        assert.ok(estimates.length > 0)
        for (const estimate of estimates) {
            const state = local.evaluateDerivativeState(estimate.parameter)
            assert.deepEqual(state.tangent, estimate.tangent)
            assert.deepEqual(state.secondDerivative, estimate.secondDerivative)
        }
    }
})

test('an identity placement leaves the local ellipse parameter walk unchanged', () => {
    withEllipse((ellipse) => {
        const identity = [
            [1, 0, 0, 0],
            [0, 1, 0, 0],
            [0, 0, 1, 0],
            [0, 0, 0, 1]
        ]
        const local = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(ellipse, 0.52, 4.7, settings)
        const placed = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(ellipse, 0.52, 4.7, {
            ...settings,
            workingSurfaceTransform: identity
        })
        assert.deepEqual(local, placed)
    })
})
