import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { resolveExtremaIsoSampleCounts } from '../../../src/brep/surfaces/bspline/extrema/extrema-iso-degeneration.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const scale of [1, 0.01]) {
    for (const transposed of [false, true]) {
        test(`singular iso projection uses reference extrema grid policy: ${scale}, transposed ${transposed}`, async () => {
            const reference = await referencePromise
            const poles = [
                [
                    [0, 0, 0],
                    [0, 0, 0],
                    [0, 0, 0]
                ],
                [
                    [1, 0, 0],
                    [1.1, 0.4, 0.3],
                    [1.3, 1, -0.1]
                ],
                [
                    [2, 0, 0.1],
                    [2.1, 0.6, 0.4],
                    [2.4, 1.3, -0.2]
                ]
            ].map((row) => row.map((point) => point.map((value) => value * scale)))
            const surface = {
                type: 'bspline_surface',
                uDegree: 2,
                vDegree: 2,
                uKnots: [0, 1],
                vKnots: [0, 1],
                uMultiplicities: [3, 3],
                vMultiplicities: [3, 3],
                uKnotVector: [0, 0, 0, 1, 1, 1],
                vKnotVector: [0, 0, 0, 1, 1, 1],
                uDomain: [0, 1],
                vDomain: [0, 1],
                controlPoints: transposed ? poles[0].map((unused, v) => poles.map((row) => row[v])) : poles
            }
            assert.deepEqual(
                resolveExtremaIsoSampleCounts(
                    surface,
                    [
                        [0, 1],
                        [0, 1]
                    ],
                    44
                ),
                transposed ? [44, 300] : [300, 44]
            )
            for (const point of [
                [0.7, 0.23, 0.08],
                [1.4, 0.72, 0.14]
            ]) {
                const target = point.map((value) => value * scale)
                const expected = reference.TraceBSplineSurfaceNewton({
                    surface,
                    point: target,
                    seedUv: [0.5, 0.5],
                    precision: 1e-12,
                    traceValueOfUv: true
                })
                assert.equal(expected.success, true)
                assert.deepEqual(BsplineSurfaceProjection.projectPointToSurface(surface, target, null, { precision: 1e-12 }), expected.solutionUv)
            }
        })
    }
}
