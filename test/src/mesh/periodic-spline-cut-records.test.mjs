import assert from 'node:assert/strict'
import test from 'node:test'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { CylinderSplineCuts } from '../../../src/mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import { PeriodicCutPlacement } from '../../../src/mesh/sampler/periodic/cut-placement.mjs'
import { SplineCutRecords } from '../../../src/mesh/sampler/periodic/spline-cut-records.mjs'

const PERIOD = 2 * Math.PI

/**
 * Builds a polynomial pcurve in the interpolator's field order.
 * @param {number[][]} poles Curve poles as UV pairs.
 * @param {number[]} [domain=[0, 1]] Parameter interval.
 * @returns {object} Independently mutable B-spline pcurve.
 */
function createCurve(poles, domain = [0, 1]) {
    const degree = poles.length - 1
    return {
        type: 'bspline_curve',
        degree,
        controlPoints: poles.map(([u, v]) => [u, v, 0]),
        knotVector: [...Array(degree + 1).fill(domain[0]), ...Array(degree + 1).fill(domain[1])],
        weights: null,
        domain
    }
}

/**
 * Creates a repeatable generator of numbers in [0, 1).
 * @param {number} state Integer start value.
 * @returns {function(): number} Next pseudo-random number.
 */
function createRandom(state) {
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

test('repeated grid cuts of reconstructed splines equal unshared intersections', () => {
    const random = createRandom(3)
    const queries = Array.from({ length: 160 }, () => {
        const center = 40 * random() - 20
        const width = random() < 0.4 ? 0.5 : 9 * random()
        const poles = Array.from({ length: 4 }, () => [center + width * (random() - 0.5), 4 * random() - 2])
        const domain = [-0.5, 1.75]
        const range = [-0.5 + 0.5 * random(), 1.75 - 0.5 * random()]
        return { poles, domain, range, seam: random() < 0.2 ? -0 : PERIOD * random() }
    })
    /**
     * Intersects a freshly reconstructed curve, as every face visit does.
     * @param {object} query Curve numbers and cutting line.
     * @returns {{parameter: number, lineParameter: number}[]} Crossings in reference order.
     */
    function cut({ poles, domain, range, seam }) {
        return CylinderSplineCuts.resolvePeriodicPcurveIntersections(createCurve(poles, domain.slice()), range.slice(), seam)
    }
    const expected = queries.map(cut)
    assert.ok(expected.filter((cuts) => cuts.length > 0).length > 10)
    assert.ok(expected.filter((cuts) => cuts.length === 0).length > 10)
    PcurveCache.withScope(() => {
        for (let repeat = 0; repeat < 3; repeat += 1) {
            for (const [index, query] of queries.entries()) {
                const cuts = cut(query)
                assert.deepEqual(cuts, expected[index])
                // A caller may relabel and shorten its own list.
                for (const item of cuts) {
                    item.parameter = NaN
                }
                cuts.length = 0
            }
        }
    })
})

test('cut records compare every input number and keep signed zeros apart', () => {
    const poles = [
        [-0.4, 0],
        [0.2, 1],
        [0.9, 2]
    ]
    PcurveCache.withScope(() => {
        const cuts = [{ parameter: 0.25, lineParameter: 0.5 }]
        const query = SplineCutRecords.find(createCurve(poles), [0, 1], 0, PERIOD)
        assert.equal(query.cuts, null)
        SplineCutRecords.retain(query, cuts)
        cuts[0].parameter = 0.75
        assert.deepEqual(SplineCutRecords.find(createCurve(poles), [0, 1], 0, PERIOD).cuts, [{ parameter: 0.25, lineParameter: 0.5 }])
        const changedKnot = createCurve(poles)
        changedKnot.knotVector[3] = 1 - 2 ** -53
        for (const [curve, domain, seam, period] of [
            [
                createCurve([
                    [-0.4, -0],
                    [0.2, 1],
                    [0.9, 2]
                ]),
                [0, 1],
                0,
                PERIOD
            ],
            [
                createCurve([
                    [-0.4, 0],
                    [0.2, 1],
                    [0.9, 2 + 2 ** -51]
                ]),
                [0, 1],
                0,
                PERIOD
            ],
            [createCurve(poles, [0, 2]), [0, 1], 0, PERIOD],
            [createCurve(poles), [-0, 1], 0, PERIOD],
            [createCurve(poles), [0, 1], -0, PERIOD],
            [createCurve(poles), [0, 1], 0, PERIOD + 2 ** -50],
            [createCurve([...poles, [1, 3]]), [0, 1], 0, PERIOD],
            [changedKnot, [0, 1], 0, PERIOD],
            [{ ...createCurve(poles), weights: [1, 1, 1] }, [0, 1], 0, PERIOD],
            [{ ...createCurve(poles), periodic: true }, [0, 1], 0, PERIOD]
        ]) {
            assert.equal(SplineCutRecords.find(curve, domain, seam, period)?.cuts ?? null, null)
        }
    })
    assert.equal(SplineCutRecords.find(createCurve(poles), [0, 1], 0, PERIOD), null)
})

test('a rational curve and one with further fields are matched by their complete contents', () => {
    PcurveCache.withScope(() => {
        for (const extra of [{ weights: [1, 0.3, 1] }, { periodic: false }]) {
            const curve = {
                ...createCurve([
                    [-0.4, 0],
                    [0.2, 1],
                    [0.9, 2]
                ]),
                ...extra
            }
            const query = SplineCutRecords.find(curve, [0, 1], 0, PERIOD)
            assert.equal(query.inputs, null)
            SplineCutRecords.retain(query, [{ parameter: 0.5, lineParameter: 1 }])
            assert.deepEqual(SplineCutRecords.find(structuredClone(curve), [0, 1], 0, PERIOD).cuts, [{ parameter: 0.5, lineParameter: 1 }])
            const edited = structuredClone(curve)
            edited.controlPoints[1][0] = 0.25
            assert.equal(SplineCutRecords.find(edited, [0, 1], 0, PERIOD).cuts, null)
        }
    })
})

test('a traced evaluation runs every solve, including curves between two grid lines', (t) => {
    const environment = process.env
    const flag = 'DEBUG_CURVE_CACHE_COEFFICIENTS'
    const previous = environment[flag]
    const excludes = t.mock.method(PeriodicCutPlacement, 'excludesSpline')
    const finds = t.mock.method(SplineCutRecords, 'find')
    t.mock.method(console, 'log', () => {})
    const curve = createCurve([
        [-3, 0],
        [-2.5, 1],
        [-2, 2]
    ])
    try {
        PcurveCache.withScope(() => {
            assert.deepEqual(CylinderSplineCuts.resolvePeriodicPcurveIntersections(curve, [0, 1], 0), [])
            assert.equal(excludes.mock.callCount(), 1)
            assert.equal(finds.mock.callCount(), 0)
            environment[flag] = '1'
            assert.deepEqual(CylinderSplineCuts.resolvePeriodicPcurveIntersections(curve, [0, 1], 0), [])
            assert.equal(excludes.mock.callCount(), 1)
            assert.equal(finds.mock.callCount(), 0)
        })
    } finally {
        if (previous === undefined) {
            delete environment[flag]
        } else {
            environment[flag] = previous
        }
    }
})
