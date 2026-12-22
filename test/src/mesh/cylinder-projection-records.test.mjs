import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { CylinderSplineFits } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/cylinder-spline-fits.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { EllipseProjections } from '../../../src/mesh/sampler/pcurves/ellipse-projections.mjs'
import { EllipseCylinderPcurve } from '../../../src/mesh/sampler/pcurves/projected-ellipse-cylinder-pcurve.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

const STEP_TEXT = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=CYLINDRICAL_SURFACE('',#4,2.);
#6=CARTESIAN_POINT('',(0.,0.,1.));#7=DIRECTION('',(0.,0.6,0.8));#8=DIRECTION('',(0.,0.8,-0.6));
#9=AXIS2_PLACEMENT_3D('',#6,#7,#8);#10=ELLIPSE('',#9,2.5,2.);
#11=CARTESIAN_POINT('',(1.9,-0.7,0.));#12=CARTESIAN_POINT('',(2.1,-0.1,0.4));
#13=CARTESIAN_POINT('',(1.9,0.9,0.3));#14=CARTESIAN_POINT('',(0.8,1.8,1.1));
#15=B_SPLINE_CURVE_WITH_KNOTS('',3,(#11,#12,#13,#14),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
#16=CARTESIAN_POINT('',(0.,0.,-1.));#17=AXIS2_PLACEMENT_3D('',#16,#2,#3);#18=CYLINDRICAL_SURFACE('',#17,2.);
ENDSEC;END-ISO-10303-21;`

/**
 * Runs a test with converted descriptors in one private mesh operation.
 * @param {function({ellipse: object, spline: object, surface: object, other: object}): void} run Receives the geometry.
 * @returns {void}
 */
function withGeometry(run) {
    const { entities } = StepEntityLinker.link(parseStep(STEP_TEXT))
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() =>
            run({
                ellipse: AnalyticGeometry.describeCurve(entities.get(10)),
                spline: AnalyticGeometry.describeCurve(entities.get(15)),
                surface: AnalyticGeometry.describeSurface(entities.get(5)),
                other: AnalyticGeometry.describeSurface(entities.get(18))
            })
        )
    )
}

/**
 * Creates a repeatable generator of numbers in [0, 1).
 * @param {number} state Integer start value.
 * @returns {function(): number} Next pseudo-random number.
 */
function createRandom(state) {
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

/**
 * Varies the precision and the preceding endpoints as neighbouring wires do: near one of the curve's ends, in different
 * periods, with and without retained working coordinates, and as explicit hints.
 * @param {function(): number} random Pseudo-random source.
 * @param {number[][]} ends Both curve endpoints in document units.
 * @param {number} scale Working units per document unit.
 * @returns {object} Projection settings of one visit.
 */
function createVisit(random, ends, scale) {
    /**
     * Creates the UV of a preceding endpoint.
     * @returns {number[]} Document UV, sometimes with separately rounded working coordinates.
     */
    function hint() {
        const u = (random() < 0.5 ? 0 : 2 * Math.PI * (Math.floor(5 * random()) - 2)) + (random() < 0.1 ? -0 : 2 * Math.PI * random())
        const v = 3 * random()
        return random() < 0.5 ? [u, v] : WorkingUv.create(u, v, u + (random() < 0.5 ? 0 : 1e-12), v * scale, 1, scale)
    }
    const modelPrecision = [1e-7, 1e-6, 1e-4, 0.05, 3][Math.floor(5 * random())]
    const settings = { lengthUnitScale: scale, modelPrecision }
    if (random() < 0.3) {
        settings.repairPrecision = 2e-7
    }
    const choice = random()
    if (choice < 0.6) {
        settings.endpointProjectionCache = Array.from({ length: 1 + Math.floor(3 * random()) }, () => {
            const point = ends[Math.floor(2 * random())].map((value) => value * scale)
            point[Math.floor(3 * random())] += random() < 0.5 ? 0 : modelPrecision * scale * 2 * random()
            return { point, uv: hint() }
        })
    }
    if (choice > 0.4 && choice < 0.9) {
        settings.endpointProjectionSeeds = [random() < 0.5 ? null : hint(), random() < 0.5 ? null : hint()]
    }
    return settings
}

/**
 * Compares two pcurves including hidden probes, retained working coordinates and signed zeros.
 * @param {object|null} actual Pcurve under test.
 * @param {object|null} expected Independent projection.
 * @param {number} scale Working units per document unit.
 * @returns {void}
 */
function assertSamePcurve(actual, expected, scale) {
    assert.deepEqual(actual, expected)
    assert.deepEqual(Object.getOwnPropertyDescriptors(actual ?? {}), Object.getOwnPropertyDescriptors(expected ?? {}))
    for (const index of actual?.projectionEndpointUvs ? [0, 1] : []) {
        assert.deepEqual(
            WorkingUv.read(actual.projectionEndpointUvs[index], [1, scale]),
            WorkingUv.read(expected.projectionEndpointUvs[index], [1, scale])
        )
    }
}

for (const scale of [1, 1 / 25.4]) {
    test(`repeated ellipse projections equal an unshared projection for varied wires at scale ${scale}`, (t) => {
        const retained = t.mock.method(EllipseProjections, 'retain')
        withGeometry(({ ellipse, surface }) => {
            const random = createRandom(5)
            let repeats = 0
            for (const [first, last] of [
                [0.4, 2.1],
                [3.9, 6.1],
                [4.2, 9.9]
            ]) {
                const ends = [first, last].map((parameter) => AnalyticGeometry.evaluateEllipsePoint(ellipse, parameter))
                for (let visit = 0; visit < 250; visit += 1) {
                    const settings = createVisit(random, ends, scale)
                    const transfer = { input: null, sameContinuation: null }
                    const reference = { input: null, sameContinuation: null }
                    const before = retained.mock.callCount()
                    const actual = EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, first, last, settings, transfer)
                    const expected = StepMeshingScope.withoutPrivateStepMeshingInputs(() =>
                        EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, first, last, settings, reference)
                    )
                    assertSamePcurve(actual, expected, scale)
                    if (retained.mock.callCount() === before && actual.degree === 3) {
                        repeats += 1
                        assert.equal(transfer.sameContinuation, reference.sameContinuation)
                    }
                    // Every reader owns its coefficients, whether it projected the curve or repeated it.
                    actual.controlPoints[0][0] += 7
                    actual.knotVector[0] -= 1
                    actual.domain[1] += 1
                    if (actual.workingUnitPcurve) {
                        actual.workingUnitPcurve.controlPoints[1][1] = -5
                        actual.parameterScaleFactor[1] = 9
                    }
                }
            }
            assert.ok(repeats > 400, `${repeats}`)
            assert.ok(retained.mock.callCount() > 20)
        })
    })

    test(`repeated cylinder spline fits equal an unshared fit for varied wires at scale ${scale}`, () => {
        withGeometry(({ spline, surface }) => {
            const random = createRandom(23)
            let builds = 0
            let fits = 0
            for (const domain of [
                [0, 1],
                [0.1, 0.8]
            ]) {
                const ends = domain.map((parameter) => BsplineCurve.evaluateParametricPosition(spline, parameter))
                for (let visit = 0; visit < 300; visit += 1) {
                    const options = createVisit(random, ends, scale)
                    const curve = { ...spline, domain }
                    const actual = CylinderSplineFits.resolve(spline, surface, domain, options, (capture) => {
                        const pcurve = AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve(curve, surface, options, capture)
                        builds += pcurve.degree === 3 ? 1 : 0
                        return pcurve
                    })
                    assertSamePcurve(actual, AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve(curve, surface, options), scale)
                    // A large tolerance accepts the endpoint chord, which has its own retention in the edge projector.
                    fits += actual.degree === 3 ? 1 : 0
                }
            }
            assert.ok(builds < fits / 2, `${builds} of ${fits}`)
            assert.ok(builds > 10)
        })
    })
}

test('ellipse projections are matched by geometry, interval and working trim', (t) => {
    const retained = t.mock.method(EllipseProjections, 'retain')
    /**
     * Projects one ellipse and reports whether an earlier result served it.
     * @param {object} ellipse Source ellipse or a working copy of it.
     * @param {object} surface Supporting cylinder or a working copy of it.
     * @param {number[]} interval Increasing parameter interval.
     * @param {object} [settings={}] Further projection settings.
     * @returns {boolean} Whether the projection was repeated from a retained one.
     */
    function repeats(ellipse, surface, interval, settings = {}) {
        const options = { lengthUnitScale: 1, modelPrecision: 1e-7, ...settings }
        const before = retained.mock.callCount()
        const actual = EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, ...interval, options)
        const expected = StepMeshingScope.withoutPrivateStepMeshingInputs(() =>
            EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, ...interval, options)
        )
        assertSamePcurve(actual, expected, 1)
        return retained.mock.callCount() === before
    }
    withGeometry(({ ellipse, surface, other }) => {
        const interval = [0.4, 2.1]
        assert.equal(repeats(ellipse, surface, interval), false)
        assert.equal(repeats(ellipse, surface, interval), true)
        assert.equal(repeats(ellipse, StepGeometryScope.copyForIndependentEvaluation(surface), interval), true)
        assert.equal(repeats({ ...ellipse, origin: ellipse.origin.slice() }, { ...surface }, interval), true)
        assert.equal(repeats(ellipse, other, interval), false)
        assert.equal(repeats(ellipse, surface, [0.4, 2.2]), false)
        assert.equal(repeats(ellipse, surface, interval, { workingCurveDomain: [0.4, 2.1] }), false)
        assert.equal(repeats(ellipse, surface, interval, { workingCurveDomain: [0.4, 2.1] }), true)
        assert.equal(repeats(ellipse, surface, interval, { lengthUnitScale: 0.5 }), false)
        // A working copy that its owner edits no longer describes the retained pair.
        const edited = { ...ellipse, origin: ellipse.origin.slice() }
        edited.origin[2] += 0.25
        assert.equal(repeats(edited, surface, interval), false)
        const mirrored = { ...ellipse, origin: [-0, 0, 1] }
        assert.equal(repeats(mirrored, surface, interval), false)
        assert.equal(repeats(ellipse, surface, interval), true)
    })
})

test('ellipse projections rebuild after eviction and once another reader can change the geometry', (t) => {
    const retained = t.mock.method(EllipseProjections, 'retain')
    withGeometry(({ ellipse, surface }) => {
        /**
         * Projects the same interval with the same settings.
         * @returns {object} Pcurve of this visit.
         */
        function project() {
            return EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, 0.4, 2.1, {
                lengthUnitScale: 1,
                modelPrecision: 1e-7
            })
        }
        const expected = project()
        assert.deepEqual(project(), expected)
        assert.equal(retained.mock.callCount(), 1)
        assert.ok(PcurveCache.getPreparedTransferStorage().set(Symbol(), {}, 64 * 1024 * 1024))
        assert.deepEqual(project(), expected)
        assert.deepEqual(project(), expected)
        assert.equal(retained.mock.callCount(), 2)
        StepMeshingScope.exposeGeometry()
        assert.deepEqual(project(), expected)
        assert.deepEqual(project(), expected)
        assert.equal(retained.mock.callCount(), 2)
        ellipse.origin[2] += 0.5
        assert.notDeepEqual(project(), expected)
    })
})
