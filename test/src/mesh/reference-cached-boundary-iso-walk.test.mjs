import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Builds a closed rational support and a trim leaving its lower boundary across the seam. */
function buildBoundaryTrim(radius, scale) {
    const radial = [
        [1, 0],
        [1, 1],
        [0, 1],
        [-1, 1],
        [-1, 0],
        [-1, -1],
        [0, -1],
        [1, -1],
        [1, 0]
    ]
    return {
        surface: {
            type: 'bspline_surface',
            uDegree: 2,
            vDegree: 1,
            uDomain: [0, 4],
            vDomain: [0, 3],
            uKnots: [0, 1, 2, 3, 4],
            vKnots: [0, 3],
            uMultiplicities: [3, 2, 2, 2, 3],
            vMultiplicities: [2, 2],
            uKnotVector: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
            vKnotVector: [0, 0, 3, 3],
            controlPoints: radial.map(([x, y]) => [
                [radius * scale * x, radius * scale * y, 0],
                [radius * scale * x, radius * scale * y, 3 * scale]
            ]),
            weights: radial.map((point, index) => [index % 2 ? Math.SQRT1_2 : 1, index % 2 ? Math.SQRT1_2 : 1])
        },
        curve: {
            type: 'bspline_curve',
            degree: 2,
            domain: [0, 1],
            knots: [0, 1],
            multiplicities: [3, 3],
            knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: [
                [radius * scale, -1e-5, 0],
                [radius * scale, scale, scale],
                [0, radius * scale, 2 * scale]
            ]
        }
    }
}

for (const radius of [2, 3.7]) {
    for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
        test(`boundary iso substitution clears the reference periodic-walk cache state: ${radius}/${scale}`, async () => {
            const { surface, curve } = buildBoundaryTrim(radius, scale)
            const expected = (await referencePromise).TraceBSplineSurfaceNewton({
                surface,
                curve,
                point: curve.controlPoints[0],
                seedUv: [0, 0],
                precision: 1e-7
            })
            assert.equal(expected.success, true)
            const samples = expected.trace.edges[0].interpolationSamples
            assert.ok(samples[0].uv[0] < 0, 'exercise whole-walk recentering across the closed seam')
            for (const cached of [false, true]) {
                const actual = BsplinePcurveWalk.sampleExactProjectedPcurveUvs(curve, surface, {
                    modelPrecision: 1e-7,
                    ...(cached ? { endpointProjectionSeeds: [[1e-8, 0], null] } : {})
                })
                assert.deepEqual(actual, samples, `all reference interpolation samples, cached ${cached}`)
            }
        })
    }
}
