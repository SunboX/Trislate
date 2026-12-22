import { PeriodicCutPlacement } from '../../../src/mesh/sampler/periodic/cut-placement.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { CylinderSplineCuts } from '../../../src/mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const degree of [2, 3, 5]) {
    test(`periodic composition retains both reference degree-${degree} intersection parameters`, async () => {
        const reference = await referencePromise
        for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
            for (const reversed of [false, true]) {
                const controlPoints = Array.from({ length: degree + 1 }, (unused, index) => [
                    -0.37 + (2.1 * index) / degree,
                    scale * (0.71 + Math.sin(index * 0.63)),
                    0
                ])
                if (reversed) controlPoints.reverse()
                const domain = [-0.7, 2.3]
                const curve = {
                    type: 'bspline_curve',
                    degree,
                    domain,
                    controlPoints,
                    weights: null,
                    knotVector: [Array(degree + 1).fill(domain[0]), Array(degree + 1).fill(domain[1])].flat()
                }
                const expected = reference.TracePlanarCurveProjection({
                    curve: {
                        degree,
                        controlPoints: controlPoints.map((point) => point.slice(0, 2)),
                        knots: domain,
                        multiplicities: [degree + 1, degree + 1],
                        domain
                    },
                    point: [0, 0],
                    lower: domain[0],
                    upper: domain[1],
                    intersectU: 0
                })
                assert.equal(expected.success, true)
                assert.deepEqual(CylinderSplineCuts.resolvePeriodicPcurveIntersections(curve, domain, 0), expected.intersections)
            }
        }
    })
}

test('repeated periodic cuts preserve working poles, trims, placement and independent root records', () => {
    const curve = {
        type: 'bspline_curve',
        degree: 2,
        domain: [0, 1],
        knotVector: [0, 0, 0, 1, 1, 1],
        controlPoints: [[-1.1, 2, 0], [0.2, -0.73, 0], [1.7, 3, 0]],
        weights: null
    }
    const changed = structuredClone(curve)
    changed.controlPoints[1][1] += 0.7
    const rational = { ...changed, weights: [1, 0.3, 1] }
    const queries = [
        [curve, [0, 1], 0, 2 * Math.PI],
        [curve, [0.8, 1], 0, 2 * Math.PI],
        [curve, [0, 1], 0.4, 2 * Math.PI],
        [curve, [0, 1], 0, 0.6],
        [{ ...curve, workingUnitPcurve: changed }, [0, 1], 0, 2 * Math.PI],
        [rational, [0, 1], 0, 2 * Math.PI]
    ]
    const expected = queries.map((args) => CylinderSplineCuts.resolvePeriodicPcurveIntersections(...args))
    assert.equal(expected[0].length, 1)
    assert.equal(expected[1].length, 0)
    assert.ok(expected[3].length > 1)
    assert.notDeepEqual(expected[0], expected[4])
    PcurveCache.withScope(() => {
        const original = CylinderSplineCuts.resolvePeriodicPcurveIntersections(...queries[0])
        original[0].lineParameter += 1
        original.length = 0
        for (const [index, args] of queries.entries()) {
            assert.deepEqual(CylinderSplineCuts.resolvePeriodicPcurveIntersections(...args), expected[index])
        }
        curve.controlPoints[1][1] = changed.controlPoints[1][1]
        assert.deepEqual(CylinderSplineCuts.resolvePeriodicPcurveIntersections(...queries[0]), expected[4])
    })
})

test('private donor pole boxes reject only disjoint reference cuts on the natural parameter interval', async () => {
    const reference = await referencePromise
    const period = 2 * Math.PI
    const seam = 0.35
    const domain = [-1, 2]
    for (const degree of [2, 3, 5]) {
        for (const offset of [-3 * period, 0, 4 * period]) {
            const controlPoints = Array.from({ length: degree + 1 }, (_, index) => [
                seam - 1 + offset + 0.25 * Math.cos(2 * index),
                Math.sin(index * 0.7),
                0
            ])
            const knotVector = [...Array(degree + 1).fill(domain[0]), ...Array(degree + 1).fill(domain[1])]
            const curve = { type: 'bspline_curve', degree, controlPoints, knotVector, weights: null, domain }
            const range = [-0.3, 1.7]
            assert.equal(PeriodicCutPlacement.excludesSpline(curve, range, seam, period), true)
            const shift = PeriodicCutPlacement.shift(Math.min(...controlPoints.map((point) => point[0])), seam, period)
            const referenceCut = reference.TracePlanarCurveProjection({
                curve: {
                    degree,
                    controlPoints: controlPoints.map(([u, v]) => [u + shift, v]),
                    knots: domain,
                    multiplicities: [degree + 1, degree + 1],
                    domain
                },
                point: [0, 0],
                lower: range[0],
                upper: range[1],
                intersectU: seam
            })
            assert.equal(referenceCut.success, true)
            assert.deepEqual(referenceCut.intersections, [])
            assert.deepEqual(CylinderSplineCuts.resolvePeriodicPcurveIntersections(curve, range, seam, period), [])
            assert.equal(PeriodicCutPlacement.excludesSpline(curve, [-2, 1], seam, period), false)
            assert.equal(PeriodicCutPlacement.excludesSpline({ ...curve, weights: Array(degree + 1).fill(1) }, range, seam, period), false)
            curve.controlPoints[0][0] = seam + offset - 1e-11
            assert.equal(PeriodicCutPlacement.excludesSpline(curve, range, seam, period), false)
            curve.controlPoints[0][0] += 0.5 * period
            assert.equal(PeriodicCutPlacement.excludesSpline(curve, range, seam, period), false)
            curve.controlPoints[0][0] += period
            assert.equal(PeriodicCutPlacement.excludesSpline(curve, range, seam, period), false)
        }
    }
})
