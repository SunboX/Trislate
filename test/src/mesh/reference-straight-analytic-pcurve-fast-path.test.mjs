import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { AnalyticPcurveProjection } from '../../../src/mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { BsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds a code-owned support whose entire trim lies inside its natural parameter rectangle. */
function planeSurface(scale = 1) {
    return {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [2, 2],
        vMultiplicities: [2, 2],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 0],
                [1, 1, 0]
            ]
        ].map((row) => row.map((point) => point.map((value) => value * scale)))
    }
}

/** Creates an analytic 3D line, circle or ellipse without a STEP wire cache. */
function sourceCurve(type) {
    return type === 'line'
        ? { type, origin: [0.2, 0.25, 0], direction: [1, 0, 0] }
        : {
              type,
              origin: [0.5, 0.5, 0],
              xAxis: [1, 0, 0],
              yAxis: [0, 1, 0],
              zAxis: [0, 0, 1],
              ...(type === 'circle' ? { radius: 0.2 } : { majorRadius: 0.2, minorRadius: 0.1 })
          }
}

test('isolated reference analytic curves preserve line fitting, interpolation, parameters and cache ownership across working scales', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        /** Suppresses unrelated reference import diagnostics. */
        print() {},
        /** Suppresses unrelated reference import diagnostics. */
        printErr() {}
    })
    for (const scale of [1, 0.1, 25.4]) {
        for (const type of ['line', 'circle', 'ellipse']) {
            const surface = planeSurface()
            const curve = sourceCurve(type)
            const domain = [0, type === 'line' ? 0.6 * scale : 1.1]
            const parameters = [domain[0], domain[1] * 0.37, domain[1]]
            const settings = { lengthUnitScale: scale, modelPrecision: 1e-7, repairPrecision: 1e-7 }
            const workingCurve = AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
            const expected = reference.TraceBSplineSurfaceNewton({
                surface: planeSurface(scale),
                analyticCurve: { ...workingCurve, domain },
                point: [0, 0, 0],
                seedUv: [0.5, 0.5],
                precision: 1e-7 * scale,
                parameters
            })
            assert.equal(expected.success, true, `${type}/${scale} reference diagnostic must construct the actual analytic source`)
            let actual
            const diagnostics = []
            const originalError = console.error
            try {
                console.error = (...values) => diagnostics.push(values)
                actual = AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, settings, { debugNewton: true })
            } finally {
                console.error = originalError
            }
            assert.equal(actual.type, expected.type)
            assert.deepEqual(actual.domain, domain)
            if (type === 'line') {
                assert.equal(expected.trace.edges[0].interpolationSamples.length, 0)
                assert.equal(
                    diagnostics.some(([label]) => label === 'DEBUG_PROJECTED_ANALYTIC_LATTICE'),
                    false,
                    'Accepted reference line fitting must precede dense UV projection'
                )
                assert.equal(actual.endpointLineProjectionState.probes[1], null)
                assert.equal(actual.endpointLineProjectionState.probes[2], null)
            } else {
                assert.ok(expected.trace.edges[0].interpolationSamples.length > 0, 'Curved reference pcurves must exercise interpolation')
                assert.equal(actual.degree, expected.degree)
            }
            for (const [index, parameter] of parameters.entries()) {
                const uv = ProjectedPcurveEvaluation.evaluateUv(actual, parameter)
                assert.deepEqual(uv.map(Math.fround), expected.uvs[index].map(Math.fround), `${type}/${scale}/${parameter}`)
                assert.ok(Math.hypot(uv[0] - expected.uvs[index][0], uv[1] - expected.uvs[index][1]) < 1e-12)
            }
            const prototype = Object.getPrototypeOf(new BsplineSurfaceEvaluationContext().resolveSurface(surface))
            const originalResolve = prototype.resolveExtremaLattice
            let projections = 0
            /** Counts global projections without altering the numerical solver. */
            prototype.resolveExtremaLattice = function (...args) {
                projections += 1
                return originalResolve.apply(this, args)
            }
            try {
                PcurveCache.withScope(() => {
                    const first = AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, settings)
                    const firstCount = projections
                    assert.ok(firstCount > 0)
                    if (type === 'line') assert.equal(firstCount, 2, 'Nonperiodic line fitting projects only its endpoints')
                    const second = AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, settings)
                    assert.equal(projections, firstCount)
                    assert.deepEqual(second, first)
                    assert.notEqual(second, first)
                    first.domain[0] = 999
                    assert.notEqual(second.domain[0], 999)
                    if (type === 'line') {
                        first.endpointLineProjectionState.probes[0][0] = 999
                        assert.notEqual(second.endpointLineProjectionState.probes[0][0], 999)
                    }
                })
            } finally {
                prototype.resolveExtremaLattice = originalResolve
            }
        }
    }
})

test('an analytic trim on a rational B-spline boundary interpolates the reference iso parameters directly', async (context) => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    // A rational quadratic spans a quarter circle. Its angle and its spline
    // parameter differ between the ends, so a straight pcurve cannot fit.
    const surface = {
        ...planeSurface(),
        uDegree: 2,
        uMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 1, 1, 1],
        controlPoints: [[1, 0], [1, 1], [0, 1]].map(([x, y]) => [[x, y, 0], [x, y, 1]]),
        weights: [[1, 1], [Math.SQRT1_2, Math.SQRT1_2], [1, 1]]
    }
    const curve = { ...sourceCurve('circle'), origin: [0, 0, 0], radius: 1 }
    const walk = context.mock.method(BsplineSurfaceProjection, 'projectCurveParameterToSurface')
    for (const domain of [[0, Math.PI / 2], [0.15, 1.3]]) {
        const parameters = [domain[0], (domain[0] + domain[1]) / 2, domain[1]]
        const expected = reference.TraceBSplineSurfaceNewton({
            surface, analyticCurve: { ...curve, domain }, point: [0, 0, 0], seedUv: [0, 0], precision: 1e-7, parameters
        })
        assert.equal(expected.success, true)
        assert.equal(expected.trace.edges[0].interpolationSamples.length, 23)
        const actual = AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, { modelPrecision: 1e-7 })
        assert.deepEqual(actual.controlPoints.map((pole) => pole.slice(0, 2)), expected.poles)
        assert.deepEqual(actual.knotVector, expected.knots.flatMap((knot, index) => new Array(expected.multiplicities[index]).fill(knot)))
        assert.deepEqual(parameters.map((parameter) => ProjectedPcurveEvaluation.evaluateUv(actual, parameter)), expected.uvs)
        assert.equal(walk.mock.callCount(), 0)
    }
})
