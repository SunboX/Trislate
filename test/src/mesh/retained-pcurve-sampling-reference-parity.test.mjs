import { PcurveRailSampling } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-sampling.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildRetainedPcurveEvaluation } from '../../../src/mesh/sampler/pcurves/retained-pcurve-evaluation.mjs'
import { resolveBsplineSurfaceIsoEdgeUvResolver } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-iso-projection.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print: () => {}, printErr: () => {} })

for (const residual of [3e-8, 3e-12]) {
    for (const transpose of [false, true]) {
        for (const weights of [null, [1, 0.9]]) {
            test(`retained near-iso pcurves keep reference adaptor values ${JSON.stringify({ transpose, weights, residual })}`, async () => {
                const reference = await referencePromise
                const parameters = [0, 0.13, 0.5, 0.91, 1]
                const poles = [
                    [2 * residual / 3, 1 + residual],
                    [1 - 5 * residual / 3, 1 - 4 * residual / 3]
                ].map((point) => (transpose ? point.toReversed() : point))
                const pcurve = {
                    type: 'bspline_curve',
                    degree: 1,
                    controlPoints: poles.map((point) => [...point, 0]),
                    knotVector: [0, 0, 1, 1],
                    domain: [0, 1],
                    weights
                }
                const curve = {
                    type: 'bspline_curve',
                    degree: 1,
                    controlPoints: [
                        [0, 1, 0],
                        [1, 1, 0]
                    ],
                    knotVector: [0, 0, 1, 1],
                    domain: [0, 1],
                    weights: null
                }
                const surface = {
                    type: 'bspline_surface',
                    uDegree: 2,
                    vDegree: 2,
                    uDomain: [0, 1],
                    vDomain: [0, 1],
                    uKnotVector: [0, 0, 0, 1, 1, 1],
                    vKnotVector: [0, 0, 0, 1, 1, 1],
                    controlPoints: [0, 0.5, 1].map((u) => [0, 0.5, 1].map((v) => (transpose ? [v, u, 0] : [u, v, 0])))
                }
                // Topological vertices need not lie at the stored pcurve's parameter
                // endpoints. Tessellate2d uses the retained polygon parameters.
                const edge = { start: [1e-5, 1, 0], end: [1 - 1e-5, 1, 0] }
                const evaluation = buildRetainedPcurveEvaluation(pcurve)
                const resolver = resolveBsplineSurfaceIsoEdgeUvResolver(
                    edge,
                    curve,
                    surface,
                    parameters,
                    evaluation,
                    undefined,
                    undefined,
                    { modelPrecision: 0.03 }
                )
                assert.equal(typeof resolver, 'function')
                const expected = reference.TracePlanarCurveProjection({
                    curve: { degree: 1, controlPoints: poles, knots: [0, 1], multiplicities: [2, 2], domain: [0, 1], weights },
                    point: poles[0],
                    lower: 0,
                    upper: 1,
                    sampleParameters: parameters
                })
                assert.equal(expected.success, true)
                for (let index = 0; index < parameters.length; index += 1) {
                    const actual = resolver(parameters[index])
                    const oracle = expected.evaluations[index].d0Point
                    assert.ok(Math.hypot(...actual.map((value, axis) => value - oracle[axis])) < 1e-14)
                    // Copied owner representations disable the separate iso resolver;
                    // their endpoint samples still come directly from the stored pcurve.
                    const retained = PcurveRailSampling.resolveBaseUv(
                        surface, curve, parameters[index], curve.controlPoints[index === 0 ? 0 : 1],
                        true, evaluation, null
                    )
                    assert.ok(Math.hypot(...retained.map((value, axis) => value - oracle[axis])) < 1e-14)
                }
                assert.equal(resolver.preservesProjectionResiduals, true)
            })
        }
    }

}

test('sampling does not invent an iso pcurve when no retained evaluation exists', () => {
    assert.equal(resolveBsplineSurfaceIsoEdgeUvResolver({}, {}, { type: 'bspline_surface' }, [0, 1]), null)
})
