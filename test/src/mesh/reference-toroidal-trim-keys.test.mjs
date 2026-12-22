import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/eligibility.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

/**
 * Builds two owned STEP descriptors and runs one operation with its reference transfer cache.
 * @param {(curve: object, surface: object) => void} run Checks within one synchronous lifetime.
 * @returns {void}
 */
function withGeometry(run) {
    const entities = StepEntityLinker.link(parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
    #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
    #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=TOROIDAL_SURFACE('',#4,3.,1.);
    #6=CARTESIAN_POINT('',(4.,0.,0.));#7=CARTESIAN_POINT('',(3.8,0.3,0.2));
    #8=CARTESIAN_POINT('',(3.6,1.3,0.8));#9=CARTESIAN_POINT('',(3.4,1.8,0.6));
    #10=B_SPLINE_CURVE_WITH_KNOTS('',3,(#6,#7,#8,#9),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
    ENDSEC;END-ISO-10303-21;`)).entities
    StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(() => {
        run(AnalyticGeometry.describeCurve(entities.get(10)), AnalyticGeometry.describeSurface(entities.get(5)))
    }))
}

/**
 * Copies all mutable settings for one fresh projection request.
 * @param {number[]} [domain=[0.125, 0.75]] Working interval on the source spline.
 * @returns {object} Independent projection settings.
 */
function options(domain = [0.125, 0.75]) {
    return {
        modelPrecision: 1e-7,
        lengthUnitScale: 1,
        trimmedDomain: domain,
        endpointProjectionSeeds: [null, null],
        endpointProjectionCache: []
    }
}

/**
 * Projects exactly the effective interval with ordinary, uncached pcurve construction projection.
 * @param {typeof AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve} raw Original, unmocked toroidal interpolator.
 * @param {object} curve Full source spline.
 * @param {object} surface Support.
 * @param {object} settings Settings, including requested trim.
 * @returns {object} Source of expected stored coefficients and raw continuation endpoints.
 */
function projectUncached(raw, curve, surface, settings) {
    const domain = settings.trimmedDomain.slice().sort((a, b) => a - b)
    return raw({ ...curve, domain }, surface, settings)
}

test('owned trimmed torus keys use the source and effective interval, while preserving all continuation inputs', (t) => {
    const raw = AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve
    const generation = t.mock.method(AnalyticPcurveInterpolation, 'buildInterpolatedToroidalPcurve')
    const memo = t.mock.method(PcurveCache, 'resolvePcurve')
    withGeometry((curve, surface) => {
        assert.deepEqual(curve.domain, [0, 1])
        const settings = options()
        const original = projectUncached(raw, curve, surface, settings)
        const sourcePoles = structuredClone(curve.controlPoints)
        const changedDomain = options([0.1875, 0.75])
        const changedSeed = options()
        changedSeed.endpointProjectionSeeds[0] = [2 * Math.PI, 0.75]
        const entry = { point: CurveGeometry.evaluatePoint(curve, settings.trimmedDomain[0]), uv: [2 * Math.PI, 0.75] }
        const another = { point: entry.point.slice(), uv: [0.5, 0.25] }
        const forward = { ...options(), endpointProjectionCache: [entry, another] }
        const reverse = { ...options(), endpointProjectionCache: [another, entry] }
        const variants = [settings, changedDomain, changedSeed, forward, reverse]
        for (const [index, variant] of variants.entries()) {
            const expected = projectUncached(raw, curve, surface, variant)
            const first = ProjectedCurveOnSurface.buildEvaluation(curve, surface, variant)
            const second = ProjectedCurveOnSurface.buildEvaluation(curve, surface, structuredClone(variant))
            assert.deepEqual(first.pcurve, expected)
            assert.deepEqual(second.pcurve, expected)
            assert.equal(generation.mock.callCount(), index + 1)
            const last = memo.mock.calls.at(-1).arguments
            assert.equal(last[0], curve, 'only the private source can identify a verified trim')
            assert.deepEqual(last[4], ['toroidal-bspline-interpolation', variant.trimmedDomain])
            assert.notEqual(first.pcurve.controlPoints[0], second.pcurve.controlPoints[0])
            first.pcurve.controlPoints[0][0] += 1
            first.pcurve.knotVector[0] += 1
            assert.deepEqual(second.pcurve, expected)
            assert.deepEqual(second.pcurve.projectionEndpointUvs, expected.projectionEndpointUvs)
        }
        assert.notDeepEqual(original.controlPoints, projectUncached(raw, curve, surface, changedDomain).controlPoints)
        assert.deepEqual(curve.controlPoints, sourcePoles)
        assert.deepEqual(curve.domain, [0, 1])
    })
})

test('foreign, observably configured, and exposed curve projections preserve their ordinary copy and evaluation paths', (t) => {
    const raw = AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve
    const memo = t.mock.method(PcurveCache, 'resolvePcurve')
    const generation = t.mock.method(AnalyticPcurveInterpolation, 'buildInterpolatedToroidalPcurve')
    withGeometry((curve, surface) => {
        const settings = options()
        const foreign = structuredClone(curve)
        const before = ProjectedCurveOnSurface.buildEvaluation(foreign, surface, settings).pcurve
        assert.deepEqual(before, projectUncached(raw, foreign, surface, settings))
        assert.notEqual(memo.mock.calls.at(-1).arguments[0], foreign)
        assert.equal(memo.mock.calls.at(-1).arguments[4], 'toroidal-bspline-interpolation')
        foreign.controlPoints[1][1] += 0.75
        const after = ProjectedCurveOnSurface.buildEvaluation(foreign, surface, settings).pcurve
        assert.notDeepEqual(after.controlPoints, before.controlPoints)
        assert.deepEqual(after, projectUncached(raw, foreign, surface, settings))
        assert.equal(generation.mock.callCount(), 2)

        let reads = 0
        const observed = {
            ...settings,
            /**
             * Exposes a fresh continuation array every time the projection consumes this setting.
             * @returns {null[]} Empty start and end seeds.
             */
            get endpointProjectionSeeds() {
                reads++
                return [null, null]
            }
        }
        for (let index = 0; index < 2; index++) {
            const actual = ProjectedCurveOnSurface.buildEvaluation(curve, surface, observed).pcurve
            assert.deepEqual(actual, projectUncached(raw, curve, surface, settings))
        }
        assert.ok(reads >= 2)
        assert.equal(generation.mock.callCount(), 4)
        assert.equal(memo.mock.callCount(), 2)

        StepMeshingScope.exposeGeometry()
        for (let index = 0; index < 2; index++) {
            const actual = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings).pcurve
            assert.deepEqual(actual, projectUncached(raw, curve, surface, settings))
        }
        assert.equal(generation.mock.callCount(), 6)
        assert.equal(memo.mock.callCount(), 2)
    })
})

test('an owned descriptor with a pole accessor uses each spread snapshot and preserves its getter behavior', (t) => {
    const raw = AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve
    const memo = t.mock.method(PcurveCache, 'resolvePcurve')
    withGeometry((curve, surface) => {
        const settings = options()
        const plain = { ...curve }
        let poles = curve.controlPoints
        let reads = 0
        Object.defineProperty(curve, 'controlPoints', {
            enumerable: true,
            configurable: true,
            /**
             * Counts observations and supplies the provider's current pole lattice.
             * @returns {number[][]} Effective control points for this read.
             */
            get() {
                reads++
                return poles
            }
        })
        for (let index = 0; index < 2; index++) {
            const expected = projectUncached(raw, { ...plain, controlPoints: poles }, surface, settings)
            const actual = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings).pcurve
            assert.deepEqual(actual, expected)
            assert.equal(reads, index + 1)
            assert.notEqual(memo.mock.calls.at(-1).arguments[0], curve)
            poles = structuredClone(poles)
            poles[1][1] += 0.75
        }
    })
})

test('a descriptor outside its private operation projects current user-editable poles', (t) => {
    const raw = AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve
    const generation = t.mock.method(AnalyticPcurveInterpolation, 'buildInterpolatedToroidalPcurve')
    const memo = t.mock.method(PcurveCache, 'resolvePcurve')
    let curve
    let surface
    withGeometry((ownedCurve, ownedSurface) => {
        curve = ownedCurve
        surface = ownedSurface
    })
    const settings = options()
    const first = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings).pcurve
    curve.controlPoints[1][1] += 0.75
    const second = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings).pcurve
    assert.notDeepEqual(first.controlPoints, second.controlPoints)
    assert.deepEqual(second, projectUncached(raw, curve, surface, settings))
    assert.equal(generation.mock.callCount(), 2)
    assert.equal(memo.mock.callCount(), 0)
})

test('stored trimmed cubic coefficients and evaluator UVs match reference pcurve construction', {
    skip: existsSync(referenceModulePath) ? false : 'The diagnostic reference module has not been built'
}, async () => {
    const reference = await createRequire(import.meta.url)(referenceModulePath)({
        locateFile: (name) => path.join(path.dirname(referenceModulePath), name),
        print: () => {},
        printErr: () => {}
    })
    withGeometry((curve, surface) => {
        for (const domain of [[0.125, 0.75], [0.1875, 0.625]]) {
            const evaluation = ProjectedCurveOnSurface.buildEvaluation(curve, surface, options(domain))
            const parameters = [domain[0], (domain[0] + domain[1]) / 2, domain[1]]
            const expected = reference.TraceAnalyticSurfaceParameters({
                surface, curve: { degree: curve.degree, controlPoints: curve.controlPoints, knots: [0, 1], multiplicities: [4, 4], domain },
                points: [[0, 0, 0]], precision: 1e-7, parameters
            })
            assert.equal(expected.success, true)
            assert.equal(evaluation.pcurve.type, expected.type)
            assert.deepEqual(evaluation.pcurve.controlPoints.map((point) => point.slice(0, 2)), expected.poles)
            const knots = expected.knots.flatMap((knot, index) => Array(expected.multiplicities[index]).fill(knot))
            assert.deepEqual(evaluation.pcurve.knotVector, knots)
            assert.deepEqual(parameters.map((parameter) => evaluation.evaluateUv(parameter)), expected.uvs)
        }
    })
})
