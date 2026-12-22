import { DegeneratePcurveSamples } from '../../../src/mesh/sampler/bspline/projected-pcurves/projected-degenerate-samples.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print: () => {},
    printErr: () => {}
})

for (const transposed of [false, true]) {
    test(`singular projected endpoints use reference 3D eligibility with transposed axes ${transposed}`, async () => {
        const reference = await referencePromise
        for (const scale of [1, 1 / 25.4]) {
            let controlPoints = [
                [
                    [0, 0, 0],
                    [0, 0, scale]
                ],
                [
                    [scale, 0, 0],
                    [0, 0, scale]
                ]
            ]
            if (transposed) controlPoints = controlPoints[0].map((unused, index) => controlPoints.map((row) => row[index]))
            const surface = {
                type: 'bspline_surface',
                uDegree: 1,
                vDegree: 1,
                uDomain: [0, 1],
                vDomain: [0, 1],
                uKnotVector: [0, 0, 1, 1],
                vKnotVector: [0, 0, 1, 1],
                controlPoints
            }
            for (const allDegenerate of [false, true]) {
                const curve = allDegenerate
                    ? { type: 'circle', origin: [0, 0, scale], xAxis: [1, 0, 0], yAxis: [0, 1, 0], radius: 1e-6 * scale }
                    : { type: 'line', origin: [0.7 * scale, 0, 0], direction: [-0.7 * scale, 0, scale] }
                for (const reverse of [false, true]) {
                    const parameters = allDegenerate ? [0, 0.2, 0.4, 0.6, 0.8] : [0, 0.25, 0.5, 0.75, 1 - 3e-7]
                    const samples = parameters.map((parameter, index) => {
                        const uv = [index === parameters.length - 1 ? 0.123456 : 0.7, allDegenerate ? 1 - 3e-7 : parameter]
                        return { parameter, uv: transposed ? uv.toReversed() : uv }
                    })
                    if (reverse) samples.reverse()
                    const expected = reference.TraceBSplineSurfaceNewton({
                        surface: {
                            uDegree: 1,
                            vDegree: 1,
                            uKnots: [0, 1],
                            vKnots: [0, 1],
                            uMultiplicities: [2, 2],
                            vMultiplicities: [2, 2],
                            controlPoints
                        },
                        point: [0, 0, 0],
                        seedUv: [0.5, 0.5],
                        precision: 1e-5 * scale,
                        degeneratedSamples: samples.map((sample) => ({ point: CurveGeometry.evaluatePoint(curve, sample.parameter), uv: sample.uv }))
                    })
                    assert.equal(expected.success, true)
                    DegeneratePcurveSamples.projectSamples(surface, curve, samples, { modelPrecision: 1e-5 * scale })
                    assert.deepEqual(
                        samples.map((sample) => sample.uv),
                        expected.degeneratedUvs
                    )
                }
            }
        }
    })
}
