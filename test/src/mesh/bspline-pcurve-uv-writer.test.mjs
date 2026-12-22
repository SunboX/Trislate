import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const loadReference = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)

test('packed pcurve UVs match planar evaluation at trims, knots and extrapolated parameters', async () => {
    const referenceBuild = await loadReference({ print() {}, printErr() {} })
    for (const degree of [1, 2, 3, 5]) {
        const knots = [0, 0.375, 1]
        const multiplicities = [degree + 1, degree, degree + 1]
        const knotVector = knots.flatMap((knot, i) => Array(multiplicities[i]).fill(knot))
        const controlPoints = Array.from({ length: knotVector.length - degree - 1 }, (_, i) => [i * 0.21, Math.sin(i * 0.37)])
        for (const rational of [false, true]) {
            const curve = {
                type: 'bspline_curve', degree, knots, multiplicities, knotVector, controlPoints, domain: [0, 1],
                weights: rational ? controlPoints.map((unused, i) => 0.67 + i * 0.1) : null
            }
            const bounds = [-0.125, 1.125]
            const sampleParameters = [bounds[0], -0.05, 0, 0.23, knots[1], 0.81, 1, 1.07, bounds[1]]
            const reference = referenceBuild.TracePlanarCurveProjection({
                curve: { ...curve, domain: bounds },
                point: [0.2, 0.4],
                lower: bounds[0],
                upper: bounds[1],
                sampleParameters
            })
            assert.equal(reference.success, true)
            const cacheIdentity = {}
            for (const out of [[91, 0, 0, 92], new Float64Array([91, 0, 0, 92])]) {
                for (const [index, parameter] of sampleParameters.entries()) {
                    BsplineCurve.writeAdaptorUv(curve, parameter, bounds, cacheIdentity, out, 1)
                    assert.deepEqual(Array.from(out), [91, ...reference.evaluations[index].d0Point, 92])
                }
            }
        }
    }
})
