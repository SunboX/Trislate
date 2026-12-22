import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Creates a polynomial patch and a diagonal or curved trim in reference working coordinates. */
function geometry(scale, kind) {
    const span = kind === 'line' ? Math.SQRT2 : 1
    return {
        surface: {
            type: 'bspline_surface',
            uDegree: 2,
            vDegree: 2,
            uDomain: [0, 1],
            vDomain: [0, 1],
            uKnots: [0, 1],
            vKnots: [0, 1],
            uMultiplicities: [3, 3],
            vMultiplicities: [3, 3],
            uKnotVector: [0, 0, 0, 1, 1, 1],
            vKnotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: Array.from({ length: 3 }, (_, u) =>
                Array.from({ length: 3 }, (_, v) => [u / 2, v / 2, (u === 2 ? 0.1 : 0) + (v === 2 ? 0.2 : 0)].map((value) => value * scale))
            )
        },
        curve: {
            type: 'bspline_curve',
            degree: 2,
            domain: [0, span],
            knots: [0, span],
            multiplicities: [3, 3],
            knotVector: [0, 0, 0, span, span, span],
            controlPoints: [
                [0, 0, 0],
                [kind === 'curved' ? 0.58 : 0.5, 0.5, 0],
                [1, 1, 0.3]
            ].map((point) => point.map((value) => value * scale))
        }
    }
}

for (const scale of [1, 0.001, 25.4]) {
    for (const kind of ['line', 'straight-spline', 'curved']) {
        test(`stored ${kind} owner retains reference pcurve coefficients and evaluations at scale ${scale}`, async () => {
            const { curve, surface } = geometry(scale, kind)
            const parameters = [0, 0.17, 0.61, 1].map((value) => value * curve.domain[1])
            const expected = (await referencePromise).TraceBSplineSurfaceNewton({
                surface,
                curve,
                point: [0, 0, 0],
                seedUv: [0, 0],
                precision: 1e-7,
                parameters
            })
            assert.equal(expected.success, true)
            const edge = {
                curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
                start: curve.controlPoints[0],
                end: curve.controlPoints.at(-1),
                transferredParameterRange: curve.domain
            }
            withMeshEvaluationScope(() => {
                /** Requests independent owner evaluators through the ordinary generated-pcurve cache. */
                const request = (overrides = {}) =>
                    PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, { modelPrecision: 1e-7, lengthUnitScale: 1, ...overrides })
                const results = [
                    {},
                    { reverseProjectionWalk: false, endpointProjectionSeeds: [null, null], endpointProjectionCache: [] },
                    { reverseProjectionWalk: null, endpointProjectionSeeds: null, endpointProjectionCache: null }
                ].map(request)
                const [first, second] = results
                assert.notEqual(first.pcurve, second.pcurve)
                for (const actual of results) {
                    assert.equal(actual.pcurve.type, expected.type)
                    assert.deepEqual(parameters.map(actual.evaluateUv), expected.uvs)
                    if (expected.type === 'bspline_curve') {
                        assert.equal(actual.pcurve.degree, expected.degree)
                        assert.deepEqual(
                            actual.pcurve.controlPoints.map((point) => point.slice(0, 2)),
                            expected.poles
                        )
                        assert.deepEqual([...new Set(actual.pcurve.knotVector)], expected.knots)
                    }
                }
            })
        })
    }
}
