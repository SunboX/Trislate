import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { PcurveRailSampling } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-sampling.mjs'
import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { buildRetainedPcurveEvaluation } from '../../../src/mesh/sampler/pcurves/retained-pcurve-evaluation.mjs'

test('private B-spline owners share one split polygon only for the same healed intervals and edge budget', (context) => {
    const text = `ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=CARTESIAN_POINT('',(0.,1.,0.));
        #3=CARTESIAN_POINT('',(1.,0.,0.));#4=CARTESIAN_POINT('',(1.,1.,1.));
        #5=B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((#1,#2),(#3,#4)),.UNSPECIFIED.,.F.,.F.,.F.,
          (2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);ENDSEC;END-ISO-10303-21;`
    const entity = StepEntityLinker.link(parseStep(text)).entities.get(5)
    const calls = context.mock.method(TangentialDeflection, 'splitCurveOnSurfaceParametersByDeflection2d')
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const surface = AnalyticGeometry.describeSurface(entity)
        const first = { id: 1 }
        const second = { id: 1 }
        const curve = { type: 'bspline_curve' }
        const owners = [{ edge: first, surface }, { edge: second, surface }]
        const evaluations = new WeakMap()
        evaluations.set(first, buildRetainedPcurveEvaluation(StraightPcurve.buildOrderedPcurve([0, 0], [1, 1], 0, 1)))
        evaluations.set(second, buildRetainedPcurveEvaluation(StraightPcurve.buildOrderedPcurve([0, 1], [1, 0], 0, 1)))
        const settings = { edgeOwnerSamplingInputs: new Map([[1, owners]]), retainedPcurveEvaluations: evaluations, linearDeflection: 0.02 }
        /**
         * Runs one owner traversal of the supplied 3D polygon.
         * @param {number[]} parameters Parameters in traversal order.
         * @param {number} [count=parameters.length] Frozen node count at the start of curve tessellation.
         * @returns {number[]} Independently owned refined parameters in traversal order.
         */
        const walk = (parameters, count = parameters.length) =>
            PcurveRailSampling.resolveOwnerSplitParameters(first, curve, surface, settings, parameters, null, count, settings)
        const reference = walk([0, 1])
        assert.ok(reference.length > 2)
        PcurveRailSampling.beginOwnerSampling(evaluations, surface)
        const polygon = walk([0, 1])
        assert.deepEqual(polygon, reference)
        polygon[0] = 100
        const recorded = calls.mock.callCount()
        assert.deepEqual(walk([1, 0]), reference.toReversed())
        assert.equal(calls.mock.callCount(), recorded)
        walk([-0, 1])
        assert.equal(calls.mock.callCount(), recorded + 2)
        walk([-0, 1], 1)
        assert.equal(calls.mock.callCount(), recorded + 4)
        owners.reverse()
        walk([-0, 1], 1)
        assert.equal(calls.mock.callCount(), recorded + 6)
        settings.linearDeflection = 1
        walk([-0, 1], 1)
        assert.equal(calls.mock.callCount(), recorded + 8)
        PcurveRailSampling.beginOwnerSampling(evaluations, surface)
        walk([-0, 1], 1)
        assert.equal(calls.mock.callCount(), recorded + 10)
        evaluations.set(second, buildRetainedPcurveEvaluation(StraightPcurve.buildOrderedPcurve([0, 0], [1, 0], 0, 1)))
        walk([-0, 1], 1)
        assert.equal(calls.mock.callCount(), recorded + 12)
        StepMeshingScope.exposeGeometry()
        walk([-0, 1], 1)
        assert.equal(calls.mock.callCount(), recorded + 14)
    }))
})
