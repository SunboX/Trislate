import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


test('reference curve root endpoint insertion retains the exact interval bound after sample accumulation', () => {
    const last = 6.2831853071796
    const curve = {
        type: 'bspline_curve',
        degree: 2,
        controlPoints: [
            [0, 0, 0],
            [last / 2, 0, 0],
            [last, 0, 0]
        ],
        knotVector: [0, 0, 0, last, last, last],
        domain: [0, last]
    }
    // The scalar root search uses repeated addition for interior samples, but
    // it inserts endpoint roots at the exact lower and upper limits.
    for (const first of [0, 5.890486225480875, 6.086835766330237]) {
        const roots = BsplineCurveProjection.collectMathFunctionRoots(curve, [last, 1, 0], [first, last], 1e-7, false, 0, curve.domain)
        assert.equal(roots.at(-1), last)
    }
})
