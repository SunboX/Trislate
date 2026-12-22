import { CircularArcApproximation } from '../../../src/mesh/sampler/torus/trimmed-faces/circular-curve-on-surface-approximation.mjs'
import { Trigonometry } from '../../../src/brep/surfaces/analytic/numeric/trigonometry.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

test('quasi-angular conversion retains reference tangent and rational weights across varied spans', async () => {
    const reference = await referencePromise
    for (const [first, last] of [
        [1.5707963267948983, Math.PI],
        [0.23, 1.71],
        [-0.7, 2.8],
        [0, 4.8],
        [0, 0.08]
    ]) {
        const expected = reference.TraceAnalyticSurfaceParameters({
            surface: { type: 'sphere', origin: [2, -3, 4], xAxis: [1, 0, 0], zAxis: [0, 0, 1], radius: 2 },
            points: [[0, 0, 0]],
            iso: { parameter: 0, domain: [first, last] },
            parameters: [first, last]
        })
        assert.equal(expected.success, true)
        const gamma = (last - first) * 0.25
        assert.equal(Trigonometry.tan(gamma), expected.tangentAtQuarterSweep)
        // A trimmed circle normalizes negative parameters before
        // conversion to a B-spline. Compare the converter at that stored interval.
        const convertedFirst = expected.curve.knots[0]
        const convertedLast = expected.curve.knots.at(-1)
        assert.deepEqual(CircularArcApproximation.buildQuasiAngularCircularArcBspline(convertedFirst, convertedLast).weights, expected.curve.weights)
    }
    assert.ok(Object.is(Trigonometry.tan(-0), -0))
})
