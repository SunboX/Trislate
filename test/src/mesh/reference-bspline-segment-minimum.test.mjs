import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import { AdaptorCurveProjection } from '../../../src/brep/curves/adaptor-curve-projection.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/**
 * Owns a working geometry lifetime for one synthetic iso projection.
 * @param {function(object):void} exercise Receives the active private token; retained evaluators can be tested after this function returns.
 * @returns {void}
 */
function withPrivateSupport(exercise) {
    const document = StepEntityLinker.link(parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=PLANE('',#4);ENDSEC;END-ISO-10303-21;`))
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const plane = AnalyticGeometry.describeSurface(document.entities.get(5))
        exercise(StepMeshingScope.capturePrivateStepGeometryInput(plane))
    }))
}

test('segment minima agree across adjacent spans and both trim endpoints', async () => {
    const reference = await referencePromise
    for (const degree of [1, 3, 5]) {
        const knots = [-2, -0.75, 0.5, 3]
        const multiplicities = [degree + 1, degree, 1, degree + 1]
        const knotVector = knots.flatMap((knot, i) => Array(multiplicities[i]).fill(knot))
        const curve = {
            type: 'bspline_curve', degree, knots, multiplicities, knotVector, domain: [-2, 3],
            controlPoints: Array.from({ length: knotVector.length - degree - 1 }, (_, i) => [i / 7, (i * i % 5) / 3, Math.sin(i)])
        }
        const segments = 20
        const step = (curve.domain[1] - curve.domain[0]) / segments
        const parameters = Array.from({ length: segments + 1 }, (_, i) => curve.domain[0] + step * i)
        const expected = reference.TraceBSplineCurveProjection({ curve, point: [0.4, 1, -0.7], precision: 1e-7, parameters })
        assert.equal(expected.success, true)
        const state = { span: null }
        const ordinary = (parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain, null, state)
        let sample
        withPrivateSupport((input) => {
            sample = BsplineCurve.createSegmentSampler(curve, curve.domain, state, input, ordinary)
            assert.ok(sample)
            for (const { parameter, adaptorD0Point: point } of expected.evaluations) {
                assert.deepEqual(sample(point, -2, step, segments, Infinity), { parameter, point, distance: 0 })
                assert.equal(sample(point, -2, step, segments, 0), null)
            }
        })
        const point = ordinary(0)
        assert.deepEqual(sample(point, 0, step, 1, Infinity), { parameter: 0, point, distance: 0 })
    }
})

test('public projection adaptors only receive the documented lookup callbacks', () => {
    const adaptor = {
        point: (parameter) => [parameter, 0, 0],
        locate: () => null,
        get sampleSegments() {
            assert.fail('Private segment sampling must be supplied separately')
        }
    }
    const nearest = AdaptorCurveProjection.refineGeometricProjection([0, 0, 0], null, [0, 1], 1e-6, adaptor)
    assert.equal(nearest.parameter, 0)
})

test('relative knot-distance shortcut preserves exact epsilon decisions at the boundaries', () => {
    for (const value of [0, -0, Number.MIN_VALUE, 3e-320, 2 ** -1022, -0.5, 1, 3.2, 2 ** 490, Number.MAX_VALUE, Infinity, NaN]) {
        for (const last of [-2, value, Infinity]) {
            const epsilon = BsplineKnotInsertion.knotComparisonEpsilon(Math.min(Math.abs(value), Math.abs(last)))
            for (const gap of [0, Number.MIN_VALUE, epsilon / 2, epsilon, epsilon * 2, 1, Infinity, NaN]) {
                assert.equal(BsplineKnotInsertion.exceedsKnotEpsilon(gap, value, last), gap > epsilon)
            }
        }
    }
})
