import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { PcurveProjectionWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/interpolation-band-matrix.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Builds a generic bicubic patch with optional rational weights in the chosen working unit. */
function createSurface(scale, rational) {
    return {
        type: 'bspline_surface',
        uDegree: 3,
        vDegree: 3,
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [4, 4],
        vMultiplicities: [4, 4],
        uKnotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        vKnotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: 4 }, (unused, u) =>
            Array.from({ length: 4 }, (other, v) => [
                scale * (2 + u / 3 + 0.1 * (v / 3) ** 2),
                scale * (-1 + v / 3),
                scale * (0.2 * Math.sin(u * 0.8) * Math.cos(v * 0.6))
            ])
        ),
        ...(rational
            ? { weights: Array.from({ length: 4 }, (unused, u) => Array.from({ length: 4 }, (other, v) => 1 + 0.08 * Math.sin(u + v))) }
            : {})
    }
}

for (const scale of [1, 0.01, 0.001, 0.0001]) {
    for (const rational of [false, true]) {
        test(`reference point projection preserves extrema failure and iso fallback at scale ${scale}, rational ${rational}`, async () => {
            const reference = await referencePromise
            const surface = createSurface(scale, rational)
            const precision = Math.max(scale * 0.001, 1e-7)
            for (const uv of [
                [0.13, 0.28],
                [0.7, 0.83]
            ]) {
                const point = BsplineSurface.evaluatePoint(surface, uv).map((value, axis) => value + scale * [0.001, -0.002, 0.003][axis])
                const expected = reference.TraceBSplineSurfaceNewton({
                    surface,
                    point,
                    seedUv: [0.5, 0.5],
                    precision,
                    traceValueOfUv: true
                })
                assert.equal(expected.success, true)
                const actual = BsplineSurfaceProjection.projectPointToSurface(surface, point, null, { precision })
                assert.deepEqual(actual, expected.solutionUv)
                if (scale <= 0.001) assert.equal(BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(surface, point), null)
            }
        })
    }
}

test('C0 surface point projection retains reference iso refinement away from its repeated knot', async () => {
    const reference = await referencePromise
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uKnots: [0, 0.45, 1],
        vKnots: [0, 1],
        uMultiplicities: [3, 2, 3],
        vMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 0.45, 0.45, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: 5 }, (unused, u) =>
            Array.from({ length: 3 }, (other, v) => [u * 0.7, v * 0.6, 0.13 * Math.sin(u + v * 0.3)])
        )
    }
    for (const uv of [
        [0.17, 0.38],
        [0.72, 0.61]
    ]) {
        const point = BsplineSurface.evaluatePoint(surface, uv).map((value, axis) => value + [2e-7, -3e-7, 1e-6][axis])
        const precision = 1e-6
        const expected = reference.TraceBSplineSurfaceNewton({
            surface,
            point,
            seedUv: [0.5, 0.5],
            precision,
            traceValueOfUv: true
        })
        assert.equal(expected.success, true)
        assert.deepEqual(BsplineSurfaceProjection.projectPointToSurface(surface, point, null, { precision }), expected.solutionUv)
        let restartedProjection = null
        const restartedUv = PcurveProjectionWalk.resolveWalkUv(surface, {}, 0, point, [0.45, 0.5], {
            modelPrecision: precision,
            onProjectionResult(result) { restartedProjection = result }
        })
        assert.deepEqual(restartedUv, expected.solutionUv)
        assert.equal(restartedProjection.gap, expected.distance)
    }
})
