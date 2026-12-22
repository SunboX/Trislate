import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { CylinderSplineFits } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/cylinder-spline-fits.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/eligibility.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Builds converted descriptors for two faces with the same cylinder geometry.
 * @param {function(object, object, object): void} run Receives the private original curve and both cylinders.
 * @returns {void}
 */
function withRail(run) {
    const data = `ISO-10303-21; HEADER; ENDSEC; DATA;
        #1=CARTESIAN_POINT('',(3.,0.,0.)); #2=CARTESIAN_POINT('',(2.3,1.8,0.2));
        #3=CARTESIAN_POINT('',(0.9,2.7,-0.3)); #4=CARTESIAN_POINT('',(0.1,3.,1.1));
        #5=CARTESIAN_POINT('',(0.,0.,0.)); #6=DIRECTION('',(0.,0.,1.)); #7=DIRECTION('',(1.,0.,0.));
        #8=AXIS2_PLACEMENT_3D('',#5,#6,#7); #9=CYLINDRICAL_SURFACE('',#8,3.);
        #10=B_SPLINE_CURVE_WITH_KNOTS('',3,(#1,#2,#3,#4),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
        #11=CYLINDRICAL_SURFACE('',#8,3.); ENDSEC; END-ISO-10303-21;`
    const { entities } = StepEntityLinker.link(parseStep(data))
    StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(() => run(
        AnalyticGeometry.describeCurve(entities.get(10)),
        AnalyticGeometry.describeSurface(entities.get(9)),
        AnalyticGeometry.describeSurface(entities.get(11))
    )))
}

test('trimmed cylinder owner adaptors retain independent source and working spline coefficients', () => {
    withRail((curve, surface) => {
        const settings = { trimmedDomain: [0.1, 0.85], lengthUnitScale: 0.1, modelPrecision: 1e-7 }
        const ordinary = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings)
        const first = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings, true)
        const again = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings, true)
        assert.equal(first.pcurve.degree, 3)
        assert.deepEqual(first.pcurve, ordinary.pcurve)
        assert.deepEqual(again.pcurve, ordinary.pcurve)
        assert.deepEqual(first.pcurve.domain, settings.trimmedDomain)
        assert.equal(first.pcurve.knotVector, first.pcurve.workingUnitPcurve.knotVector)
        assert.equal(first.pcurve.domain, first.pcurve.workingUnitPcurve.domain)
        for (const source of [first.pcurve, first.pcurve.workingUnitPcurve]) {
            source.controlPoints[0][0] += 1
            source.degree = 1
        }
        first.pcurve.knotVector[0] = -50
        first.pcurve.domain[0] = -60
        first.pcurve.parameterScaleFactor[1] = 2
        first.pcurve.projectionEndpointUvs[0][0] = -70
        assert.deepEqual(again.pcurve, ordinary.pcurve)
        assert.deepEqual(again.evaluatePoint(0.5), ordinary.evaluatePoint(0.5))
        assert.deepEqual(again.evaluateDerivativeState(0.55), ordinary.evaluateDerivativeState(0.55))
        assert.deepEqual(WorkingUv.read(again.pcurve.projectionEndpointUvs[0], [1, 0.1]),
            WorkingUv.read(ordinary.pcurve.projectionEndpointUvs[0], [1, 0.1]))
        const hidden = Object.getOwnPropertyDescriptor(again.pcurve.workingUnitPcurve, 'projectionEndpointUvs')
        assert.equal(hidden.enumerable, false)
        assert.equal(Object.isFrozen(hidden.value[0]), true)
        assert.deepEqual(hidden, Object.getOwnPropertyDescriptor(ordinary.pcurve.workingUnitPcurve, 'projectionEndpointUvs'))
    })
})

test('cylinder fits repeat for hints with the same reference continuation and rebuild for another period, trim or support', () => {
    withRail((curve, surface, other) => {
        let builds = 0
        /**
         * Counts actual ordered reconstructions through the production generator.
         * @param {object} options Owner-local topology repair options.
         * @param {number[]} [domain=curve.domain] Actual projected interval.
         * @param {object} [support=surface] Owner's cylindrical surface.
         * @returns {object|null} Interpolated cylinder representation.
         */
        function fit(options, domain = curve.domain, support = surface) {
            return CylinderSplineFits.resolve(curve, support, domain, options, (capture) => {
                builds++
                return AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve({ ...curve, domain }, support, options, capture)
            })
        }
        const point = [3, 0, 0]
        const first = WorkingUv.create(1, 0, 1, 0, 1, 1)
        const next = WorkingUv.create(1, 0, 1, -0, 1, 1)
        const settings = { lengthUnitScale: 1, modelPrecision: 1e-7 }
        const previous = [{ point, uv: first }, { point: [0, 3, 1], uv: next }]
        // The line fit uses the hint only to select a period. Its axial coordinate, its position in the
        // preceding wire and an endpoint tolerance therefore leave the approximated curve unchanged.
        for (const [expectedBuilds, options, domain, support] of [
            [1, settings], [1, { ...settings, endpointProjectionSeeds: [first, null] }], [0, { ...settings, endpointProjectionSeeds: [next, null] }],
            [0, { ...settings, endpointProjectionCache: previous }], [0, { ...settings, endpointProjectionCache: previous.toReversed() }],
            [0, { ...settings, endpointProjectionCache: [{ point, uv: next }, previous[1]] }],
            [1, { ...settings, endpointProjectionSeeds: [[1 + 4 * Math.PI, 0], null] }],
            [0, { ...settings, computedProjectionEndpointTolerances: [1e-7, 2e-7] }], [0, { ...settings, repairPrecision: 8e-7 }],
            [1, settings, [0.1, 0.9]], [1, settings, curve.domain, other]
        ]) {
            const before = builds
            const result = fit(options, domain, support)
            assert.equal(result.degree, 3)
            assert.deepEqual(
                result,
                AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve({ ...curve, domain: domain ?? curve.domain }, support ?? surface, options)
            )
            assert.deepEqual(fit(options, domain, support), result)
            assert.equal(builds, before + expectedBuilds)
        }
        for (const options of [{ ...settings, onProgress: () => {} }, { ...settings, surfaceProjectionResult: {} }]) {
            const before = builds
            fit(options)
            fit(options)
            assert.equal(builds, before + 2)
        }
        // Topology repair has already selected the replacement piece before it enters this projector.
        const beforeReplay = builds
        assert.deepEqual(fit({ ...settings, replaySharedEdgeReplacements: true }), fit(settings))
        assert.equal(builds, beforeReplay)
        const retained = fit(settings)
        const atCapacity = builds
        const storage = PcurveCache.getPreparedTransferStorage()
        assert.ok(storage.set(Symbol(), {}, 64 * 1024 * 1024))
        assert.deepEqual(fit(settings), retained)
        assert.deepEqual(fit(settings), retained)
        assert.equal(builds, atCapacity + 1)
        const before = builds
        StepMeshingScope.exposeGeometry()
        fit(settings)
        fit(settings)
        assert.equal(builds, before + 2)
    })
})

test('private cylinder fit lookup leaves foreign and observed option access to the projector', () => {
    withRail((curve, surface) => {
        let reads = 0
        const options = Object.defineProperty({}, 'endpointProjectionSeeds', {
            enumerable: true,
            /** Reads the previous endpoint hints. @returns {null[]} A pair of missing seeds. */
            get() {
                reads++
                return [null, null]
            }
        })
        /**
         * Simulates the ordinary projection reading its seeds once.
         * @param {{spline: object|null}|null} capture Result witness; absent for ordinary projection.
         * @returns {null} Projection failure, independently of any previous fit.
         */
        function readSeeds(capture) {
            assert.equal(capture, null)
            assert.deepEqual(options.endpointProjectionSeeds, [null, null])
            return null
        }
        assert.equal(CylinderSplineFits.resolve({ ...curve }, surface, curve.domain, options, readSeeds), null)
        assert.equal(reads, 1)
        assert.equal(CylinderSplineFits.resolve(curve, { ...surface }, curve.domain, options, readSeeds), null)
        assert.equal(reads, 2)
        StepMeshingScope.exposeGeometry()
        assert.equal(CylinderSplineFits.resolve(curve, surface, curve.domain, options, readSeeds), null)
        assert.equal(reads, 3)
    })
})

test('empty edge diagnostic prints every cylindrical reconstruction with an omitted edge identifier', (t) => {
    const environment = process.env
    const flag = 'DEBUG_PROJECTED_PCURVE_EDGE_ID'
    const previous = environment[flag]
    const errors = t.mock.method(console, 'error', () => {})
    environment[flag] = ''
    try {
        withRail((curve, surface) => {
            const options = { trimmedDomain: [0.1, 0.9] }
            ProjectedCurveOnSurface.buildEvaluation(curve, surface, options, true)
            ProjectedCurveOnSurface.buildEvaluation(curve, surface, options, true)
        })
        assert.equal(errors.mock.calls.filter(({ arguments: args }) => args[0] === 'DEBUG_PROJECTED_CYLINDER_PCURVE').length, 2)
    } finally {
        if (previous === undefined) {
            delete environment[flag]
        } else {
            environment[flag] = previous
        }
    }
})

test('alternating original and replaced curve ranges reproduce reference cylindrical spline poles and knots', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {}, printErr: () => {}
    })
    withRail((curve, surface) => {
        for (const scale of [1, 0.1]) {
            for (const domain of [[0, 1], [0.125, 0.875], [0.25, 0.75]]) {
                const parameters = [domain[0], (domain[0] + domain[1]) / 2, domain[1]]
                const expected = reference.TraceAnalyticSurfaceParameters({
                    surface: { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale },
                    curve: {
                        degree: curve.degree, knots: [0, 1], multiplicities: [4, 4], domain,
                        controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale))
                    },
                    points: [surface.origin], parameters, precision: 1e-7 * scale
                })
                assert.ok(expected.success)
                for (const replay of [false, true, false]) {
                    const settings = { lengthUnitScale: scale, modelPrecision: 1e-7, trimmedDomain: domain, replaySharedEdgeReplacements: replay }
                    const fit = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings, true)
                    const working = fit.pcurve.workingUnitPcurve
                    assert.equal(working.degree, expected.degree)
                    assert.deepEqual(working.controlPoints.map((point) => point.slice(0, 2)), expected.poles)
                    assert.deepEqual(working.knotVector,
                        expected.knots.flatMap((knot, index) => new Array(expected.multiplicities[index]).fill(knot)))
                }
            }
        }
    })
})

test('independent adaptors for the same STEP cylinder retain one fit with separately owned coefficients', () => {
    withRail((curve, surface, other) => {
        let builds = 0
        const settings = { lengthUnitScale: 0.1, modelPrecision: 1e-7 }
        const copies = [StepGeometryScope.copyForIndependentEvaluation(surface), StepGeometryScope.copyForIndependentEvaluation(surface)]
        /**
         * Counts the full projections used to serve one read-only surface adaptor.
         * @param {object} support Original or independently copied cylinder descriptor.
         * @returns {object} Newly owned pcurve.
         */
        function fit(support) {
            return CylinderSplineFits.resolve(curve, support, curve.domain, settings, (capture) => {
                builds++
                return AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve(curve, support, settings, capture)
            })
        }
        const first = fit(copies[0])
        const second = fit(surface)
        assert.equal(builds, 1)
        assert.deepEqual(first, second)
        first.controlPoints[0][0] += 1
        first.workingUnitPcurve.controlPoints[0][1] += 1
        assert.deepEqual(fit(copies[1]), second)
        assert.equal(builds, 1)
        fit(other)
        assert.equal(builds, 2)
        fit({ ...surface })
        assert.equal(builds, 3)
        StepMeshingScope.exposeGeometry()
        fit(copies[0])
        assert.equal(builds, 4)
    })
})
