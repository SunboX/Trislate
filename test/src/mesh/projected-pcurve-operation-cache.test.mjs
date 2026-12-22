import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
    BsplineSurfaceEvaluationContext,
    withBsplineSurfaceEvaluationContext
} from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/** Builds a quadratic patch and its exact diagonal trim in a varied coordinate frame. */
function buildTrim(scale, translated) {
    /** Places one synthetic pole without changing its parameterization. */
    const place = (point) => point.map((value, axis) => value * scale + (translated ? [2.1, -3.7, 0.4][axis] : 0))
    return {
        surface: {
            type: 'bspline_surface',
            uDegree: 2,
            vDegree: 2,
            uDomain: [0, 1],
            vDomain: [0, 1],
            uKnotVector: [0, 0, 0, 1, 1, 1],
            vKnotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: Array.from({ length: 3 }, (_, i) =>
                Array.from({ length: 3 }, (_, j) => place([i / 2, j / 2, (i === 2 ? 0.1 : 0) + (j === 2 ? 0.2 : 0)]))
            ),
            weights: null
        },
        curve: {
            type: 'bspline_curve',
            degree: 2,
            controlPoints: [
                [0, 0, 0],
                [0.5, 0.5, 0],
                [1, 1, 0.3]
            ].map(place),
            weights: null,
            knotVector: [0, 0, 0, 1, 1, 1],
            domain: [0, 1]
        }
    }
}

for (const [scale, translated] of [
    [1, false],
    [0.1, true],
    [25.4, true]
]) {
    test(`one projected pcurve reuses its reference extrema lattice without changing coefficients: ${scale}/${translated}`, () => {
        const { surface, curve } = buildTrim(scale, translated)
        const prototype = Object.getPrototypeOf(new BsplineSurfaceEvaluationContext().resolveSurface(surface))
        const original = prototype.resolveExtremaLattice
        let latticeBuilds = 0
        let projectionCalls = 0
        prototype.resolveExtremaLattice = function (u, v, buildLattice) {
            projectionCalls += 1
            return original.call(this, u, v, () => {
                latticeBuilds += 1
                return buildLattice()
            })
        }
        try {
            // The projection retains its distance extrema grid across successive queries.
            const expected = withBsplineSurfaceEvaluationContext(surface, () =>
                PcurveApproximation.build(curve, surface)
            )
            const expectedBuilds = latticeBuilds
            latticeBuilds = 0
            projectionCalls = 0
            const actual = PcurveApproximation.build(curve, surface)
            assert.ok(projectionCalls > 1, 'exercise multiple target projections')
            assert.deepEqual(actual, expected, 'all pcurve coefficients, knots and endpoint state stay exact')
            assert.equal(latticeBuilds, expectedBuilds, 'standalone generation must retain the same operation-scoped grid')
            assert.equal(latticeBuilds, 1)
        } finally {
            prototype.resolveExtremaLattice = original
        }
    })
}

for (const curved of [false, true]) {
    test(`owner pcurve selection reuses one projection without changing its geometry: ${curved}`, async () => {
        const { PcurveEvaluation } =
            await import('../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs')
        const { surface, curve } = buildTrim(1, true)
        if (curved) curve.controlPoints[1][0] += 0.08
        const edge = {
            curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
            start: curve.controlPoints[0],
            end: curve.controlPoints.at(-1)
        }
        const settings = { modelPrecision: 1e-7, lengthUnitScale: 1 }
        const expected = PcurveEvaluation.resolveBsplineEvaluation(curve, surface, {
            ...settings,
            trimmedDomain: curve.domain
        })
        const prototype = Object.getPrototypeOf(new BsplineSurfaceEvaluationContext().resolveSurface(surface))
        const original = prototype.resolveExtremaLattice
        let latticeBuilds = 0
        prototype.resolveExtremaLattice = function (u, v, buildLattice) {
            return original.call(this, u, v, () => {
                latticeBuilds += 1
                return buildLattice()
            })
        }
        try {
            const actual = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings)
            assert.equal(latticeBuilds, 1, 'the endpoint probe and final owner must share the same projection')
            assert.deepEqual(actual.pcurve.controlPoints, expected.pcurve.controlPoints)
            assert.deepEqual(actual.pcurve.knotVector, expected.pcurve.knotVector)
            for (const parameter of [0, 0.13, 0.5, 0.89, 1]) {
                assert.deepEqual(actual.evaluateUv(parameter), expected.evaluateUv(parameter))
                assert.deepEqual(actual.evaluatePoint(parameter), expected.evaluatePoint(parameter))
            }
        } finally {
            prototype.resolveExtremaLattice = original
        }
    })
}
