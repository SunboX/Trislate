import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { resolveProjectedAnalyticBoundaryIsoEndpoints } from '../../../src/mesh/sampler/sampling/projected-analytic-boundary-iso.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })

/** Builds a code-owned bicubic patch with a curved boundary in working coordinates. */
function createSurface(scale) {
    return {
        type: 'bspline_surface', uDegree: 3, vDegree: 3,
        uKnots: [0, 1], vKnots: [0, 1], uMultiplicities: [4, 4], vMultiplicities: [4, 4],
        uKnotVector: [0, 0, 0, 0, 1, 1, 1, 1], vKnotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        uDomain: [0, 1], vDomain: [0, 1],
        controlPoints: Array.from({ length: 4 }, (_, u) => Array.from({ length: 4 }, (_, v) => [
            scale * (2 + u / 3 + 0.1 * (v / 3) ** 2), scale * (-1 + v / 3),
            scale * (0.2 * Math.sin(u * 0.8) * Math.cos(v * 0.6))
        ]))
    }
}

for (const scale of [1, 0.01, 0.001]) {
    test(`boundary iso endpoint projection retains reference extended root interval at scale ${scale}`, async () => {
        const reference = await referencePromise
        const surface = createSurface(scale)
        for (const [isoAxis, isoValue, variable] of [[0, 0, 0.28], [0, 1, 0.63], [1, 0, 0.37], [1, 1, 0.81]]) {
            const uv = isoAxis === 0 ? [isoValue, variable] : [variable, isoValue]
            const point = BsplineSurface.evaluatePoint(surface, uv)
            const expected = reference.TraceBSplineSurfaceNewton({surface, point, seedUv: uv, precision: 1e-7, isoAxis, isoValue})
            assert.equal(expected.success, true)
            const actual = resolveProjectedAnalyticBoundaryIsoEndpoints(surface, [point, BsplineSurface.evaluatePoint(surface, [0.5, 0.5])])[0]
            const expectedUv = isoAxis === 0 ? [isoValue, expected.parameter] : [expected.parameter, isoValue]
            assert.deepEqual(actual, expectedUv)
        }
    })
}
