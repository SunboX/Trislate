import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { BsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Builds a quadratic trim whose UVs are a straight interior line on a bilinear support. */
function geometry(scale) {
    return {
        surface: {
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
                    [1, 1, 0.2]
                ]
            ].map((row) => row.map((p) => p.map((v) => v * scale)))
        },
        curve: {
            type: 'bspline_curve',
            degree: 2,
            domain: [0, 1],
            knots: [0, 1],
            multiplicities: [3, 3],
            knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: [
                [0.2, 0.25, 0.01],
                [0.5, 0.5, 0.035],
                [0.8, 0.75, 0.12]
            ].map((p) => p.map((v) => v * scale))
        }
    }
}

for (const scale of [1, 0.1, 25.4]) {
    test(`reference straight-pcurve gate avoids the dense walk and unused nonperiodic projections: ${scale}`, async () => {
        const { surface, curve } = geometry(scale)
        const parameters = [0, 0.37, 1]
        const expected = (await referencePromise).TraceBSplineSurfaceNewton({
            surface,
            curve,
            point: curve.controlPoints[0],
            seedUv: [0, 0],
            precision: 1e-7,
            parameters
        })
        assert.equal(expected.success, true)
        assert.equal(expected.trace.edges[0].interpolationSamples.length, 0, 'reference line fitting must accept before interpolation')
        const prototype = Object.getPrototypeOf(new BsplineSurfaceEvaluationContext().resolveSurface(surface))
        const resolve = prototype.resolveExtremaLattice
        let projections = 0
        /** Observes global projection calls without altering the reference grid calculations. */
        prototype.resolveExtremaLattice = function (...args) {
            projections += 1
            return resolve.apply(this, args)
        }
        let actual
        try {
            actual = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, { modelPrecision: 1e-7 })
        } finally {
            prototype.resolveExtremaLattice = resolve
        }
        assert.equal(projections, 2, 'only the two interior endpoints require global projection')
        assert.equal(actual.endpointLineProjectionState.probes[1], null)
        assert.equal(actual.endpointLineProjectionState.probes[2], null)
        parameters.forEach((parameter, index) => {
            const uv = ProjectedPcurveEvaluation.evaluateUv(actual, parameter)
            assert.deepEqual(uv.map(Math.fround), expected.uvs[index].map(Math.fround))
            assert.ok(Math.hypot(uv[0] - expected.uvs[index][0], uv[1] - expected.uvs[index][1]) < 1e-12)
        })
    })
}
