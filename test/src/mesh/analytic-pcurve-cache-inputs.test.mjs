import { AnalyticPcurveProjection } from '../../../src/mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { BsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/** Creates an independently described planar support with dimensionless B-spline UVs. */
function geometry() {
    return {
        curve: { type: 'line', origin: [0.2, 0.3, 0], direction: [0.7, 0.1, 0], domain: [0, 0.6] },
        surface: {
            type: 'bspline_surface',
            uDegree: 1,
            vDegree: 1,
            uDomain: [0, 1],
            vDomain: [0, 1],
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
            ]
        }
    }
}

for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
    test(`analytic pcurve caching keys actual reference precision and continuation at scale ${scale}`, () => {
        const { curve, surface } = geometry()
        const domain = [0, 0.6]
        const settings = { lengthUnitScale: scale, modelPrecision: 1e-5, repairPrecision: 1e-6 }
        const expected = AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, settings)
        assert.ok(expected)
        const original = BsplineSurfaceEvaluationContext.prototype.resolveSurface
        let reductions = 0
        /** Observes real surface preparation without replacing projector arithmetic. */
        BsplineSurfaceEvaluationContext.prototype.resolveSurface = function (support) {
            reductions += 1
            return original.call(this, support)
        }
        try {
            withMeshEvaluationScope(() => {
                assert.deepEqual(AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, settings), expected)
                assert.ok(reductions > 0)
                reductions = 0
                const aliasedOptions = {
                    lengthUnitScale: scale,
                    modelPrecision: 3,
                    workingModelPrecision: 4,
                    repairPrecision: 5,
                    maxPrecision: 6,
                    previousProjectionGap: 7
                }
                assert.deepEqual(AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, settings, aliasedOptions), expected)
                assert.equal(reductions, 0, 'unused option copies must not reconstruct the same reference pcurve')
                assert.deepEqual(
                    AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, {
                        ...settings,
                        modelPrecision: 2e-5
                    }),
                    expected
                )
                assert.equal(reductions, 0, 'an overriding TopologyRepair precision retains the same actual projector precision')
                AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, { ...settings, repairPrecision: 2e-6 })
                assert.ok(reductions > 0, 'changed effective precision must regenerate')
                for (const options of [
                    { reverseProjectionWalk: true },
                    { endpointProjectionSeeds: [[0.2, 0.3], null] },
                    { endpointProjectionCache: [{ point: [0.2 * scale, 0.3 * scale, 0], uv: [0.2, 0.3] }] },
                    { diagnostic: () => {} }
                ]) {
                    reductions = 0
                    AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, settings, options)
                    assert.ok(reductions > 0, 'continuation, direction and diagnostic dependencies remain distinct')
                }
            })
        } finally {
            BsplineSurfaceEvaluationContext.prototype.resolveSurface = original
        }
    })
}
