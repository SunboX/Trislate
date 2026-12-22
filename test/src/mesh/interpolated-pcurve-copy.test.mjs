import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { InterpolatedPcurveCopy } from '../../../src/mesh/sampler/bspline/projected-pcurves/interpolated-pcurve-copy.mjs'
import { PcurveCopyFactory } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-copy-factory.mjs'
import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

const STEP_TEXT = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=SPHERICAL_SURFACE('',#4,3.);#6=CONICAL_SURFACE('',#4,3.,0.4);
#7=CARTESIAN_POINT('',(2.9,-0.5,0.2));#8=CARTESIAN_POINT('',(2.8,0.7,0.9));
#9=CARTESIAN_POINT('',(1.9,1.8,1.5));#10=CARTESIAN_POINT('',(0.4,2.2,2.));
#11=B_SPLINE_CURVE_WITH_KNOTS('',3,(#7,#8,#9,#10),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
ENDSEC;END-ISO-10303-21;`

/**
 * Runs a test with a converted spline, sphere and cone in one private mesh operation.
 * @param {function(object, object, object): void} run Receives the curve, the sphere and the cone.
 * @returns {void}
 */
function withGeometry(run) {
    const { entities } = StepEntityLinker.link(parseStep(STEP_TEXT))
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() =>
            run(
                AnalyticGeometry.describeCurve(entities.get(11)),
                AnalyticGeometry.describeSurface(entities.get(5)),
                AnalyticGeometry.describeSurface(entities.get(6))
            )
        )
    )
}

/**
 * Compares the complete property layout of two pcurves, including hidden and frozen probes.
 * @param {object} actual Copy under test.
 * @param {object} expected Reference copy.
 * @returns {void}
 */
function assertSameLayout(actual, expected) {
    assert.deepEqual(Reflect.ownKeys(actual), Reflect.ownKeys(expected))
    assert.deepEqual(Object.getOwnPropertyDescriptors(actual), Object.getOwnPropertyDescriptors(expected))
    if (expected.projectionEndpointUvs) {
        assert.equal(Object.isFrozen(actual.projectionEndpointUvs), Object.isFrozen(expected.projectionEndpointUvs))
    }
    if (expected.workingUnitPcurve) {
        assertSameLayout(actual.workingUnitPcurve, expected.workingUnitPcurve)
    }
}

test('copied interpolations equal the general copy plan and stay independent', () => {
    withGeometry((curve, sphere, cone) => {
        const samples = Array.from({ length: 9 }, (_, index) => ({
            parameter: index / 8,
            uv: [Math.sin(index), index === 4 ? -0 : 0.1 * index]
        }))
        const plain = PcurveInterpolation.buildInterpolatedFromSamples({ domain: [0, 1] }, samples)
        const twin = PcurveInterpolation.buildInterpolatedFromSamples({ domain: [0, 1] }, samples)
        const scaled = {
            ...twin,
            controlPoints: twin.controlPoints.map((pole) => [pole[0], pole[1] / 0.5, 0]),
            workingUnitPcurve: twin,
            parameterScaleFactor: [1, 0.5]
        }
        const projected = [0.25, 1].flatMap((lengthUnitScale) => [
            AnalyticPcurveInterpolation.buildInterpolatedSphericalPcurve(curve, sphere, { lengthUnitScale, modelPrecision: 1e-7 }),
            AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, cone, { lengthUnitScale, modelPrecision: 1e-7 })
        ])
        let fitted = 0
        for (const source of [plain, scaled, ...projected]) {
            const storage = { bytes: 0 }
            const create = InterpolatedPcurveCopy.create(source, storage)
            if (!create) {
                continue
            }
            fitted += 1
            assert.ok(storage.bytes > 8 * 3 * source.controlPoints.length)
            const reference = PcurveCopyFactory.create(source)()
            assertSameLayout(create(), reference)
            // The interpolator gives both unit systems the same knots, and a repeated reader receives them alike.
            const working = create().workingUnitPcurve
            assert.equal(working === undefined, source.workingUnitPcurve === undefined)
            for (const field of working ? ['knotVector', 'domain'] : []) {
                const copy = create()
                assert.equal(copy[field] === copy.workingUnitPcurve[field], source[field] === source.workingUnitPcurve[field])
            }
            const edited = create()
            for (const target of [source, edited]) {
                target.controlPoints[0][0] += 1
                target.knotVector[0] -= 1
                target.domain[1] += 1
                if (target.workingUnitPcurve) {
                    target.workingUnitPcurve.controlPoints[1].fill(9)
                    target.parameterScaleFactor[1] = 7
                }
            }
            assertSameLayout(create(), reference)
        }
        assert.ok(fitted >= 4, `${fitted}`)
    })
})

test('other pcurve representations keep the general copy plan', () => {
    const samples = Array.from({ length: 9 }, (_, index) => ({ parameter: index / 8, uv: [Math.sin(index), 0.1 * index] }))
    const fit = PcurveInterpolation.buildInterpolatedFromSamples({ domain: [0, 1] }, samples)
    for (const other of [
        { type: 'line', origin: [0, 0], direction: [1, 0] },
        { ...fit, degree: 1 },
        { ...fit, weights: fit.controlPoints.map(() => 1) },
        { ...fit, debugEdgeId: 4 },
        { ...fit, workingUnitPcurve: { ...fit, degree: 1 }, parameterScaleFactor: [1, 2] },
        {
            ...fit,
            projectionEndpointUvs: [
                [0, 0],
                [1, 1]
            ]
        }
    ]) {
        assert.equal(InterpolatedPcurveCopy.create(other, { bytes: 0 }), null)
    }
})

test('spherical fits repeat only for the same units, precision and endpoint hints', (t) => {
    const builds = t.mock.method(PcurveInterpolation, 'buildInterpolatedFromSamples')
    const shared = t.mock.method(PcurveInterpolation, 'buildInterpolatedPcurve')
    withGeometry((curve, sphere) => {
        const base = { lengthUnitScale: 1, modelPrecision: 1e-7 }
        let previous = builds.mock.callCount() + shared.mock.callCount()
        for (const [repeats, options] of [
            [false, base],
            [true, base],
            [true, { ...base, debugEdgeId: 12 }],
            [true, { modelPrecision: 4, repairPrecision: 1e-7, lengthUnitScale: 1 }],
            [false, { ...base, lengthUnitScale: 0.5 }],
            [false, { ...base, modelPrecision: 1e-5 }],
            [false, { ...base, endpointProjectionSeeds: [[2 * Math.PI, 0.1], null] }],
            [false, { ...base, endpointProjectionSeeds: [null, [2 * Math.PI, 0.1]] }],
            [true, { ...base, endpointProjectionSeeds: [[2 * Math.PI, 0.1], null] }],
            [true, base]
        ]) {
            const actual = AnalyticPcurveInterpolation.buildInterpolatedSphericalPcurve(curve, sphere, options)
            const count = builds.mock.callCount() + shared.mock.callCount()
            assert.equal(count === previous, repeats, JSON.stringify(options))
            const expected = StepMeshingScope.withoutPrivateStepMeshingInputs(() =>
                AnalyticPcurveInterpolation.buildInterpolatedSphericalPcurve({ ...curve }, { ...sphere }, { ...options, onUnshared() {} })
            )
            assert.ok(builds.mock.callCount() + shared.mock.callCount() > count)
            assertSameLayout(actual, expected)
            actual.controlPoints[0][0] += 1
            previous = builds.mock.callCount() + shared.mock.callCount()
        }
    })
})
