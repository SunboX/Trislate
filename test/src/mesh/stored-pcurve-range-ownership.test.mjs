import { StoredPcurveParameters } from '../../../src/mesh/sampler/pcurves/stored/parameters.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

test('supplied pcurve projections follow the current trim, curve, support and working units on one edge', async () => {
    const reference = await referenceReady
    const edge = {}
    const domain = [-0.1, 0.9]
    const curve = { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0], domain: [-0.4, 1.3] }
    const pcurve = { type: 'bspline_curve', degree: 1, controlPoints: [[-0.1, 0], [0.9, 0]], knotVector: [-0.1, -0.1, 0.9, 0.9], domain }
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [-0.2, 1],
        vDomain: [-0.2, 0.2],
        uKnotVector: [-0.2, -0.2, 1, 1],
        vKnotVector: [-0.2, -0.2, 0.2, 0.2],
        controlPoints: [
            [[-0.2, -0.2, 0], [-0.2, 0.2, 0]],
            [[1, -0.2, 0], [1, 0.2, 0]]
        ]
    }

    /** The bilinear support is a translated XY plane. Project its 3D endpoints onto the equivalent plane. */
    function check(range, scale = 1, shift = 0) {
        const settings = { lengthUnitScale: scale }
        const result = StoredPcurveParameters.resolveMatchingDomainPcurveDomain(edge, surface, pcurve, curve, domain, range, settings)
        const fresh = StoredPcurveParameters.resolveMatchingDomainPcurveDomain({}, structuredClone(surface), structuredClone(pcurve), curve, domain, range, settings)
        assert.deepEqual(result, fresh)
        for (const [index, value] of range.entries()) {
            const projection = reference.TracePlanarCurveProjection({
                curve: {
                    ...pcurve,
                    knots: domain,
                    multiplicities: [2, 2],
                    controlPoints: pcurve.controlPoints.map(([u, v]) => [u * scale, v * scale])
                },
                support: { type: 'plane', origin: [shift * scale, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
                point: [(curve.origin[0] + value * curve.direction[0]) * scale, 0, 0],
                lower: domain[0],
                upper: domain[1],
                precision: 1e-7
            })
            assert.equal(projection.success, true)
            assert.ok(Math.abs(result[index] - projection.parameter) <= 4 * Number.EPSILON, JSON.stringify({ result, projection }))
        }
        return result
    }

    PcurveCache.withScope(() => {
        const original = check([0.2, 0.7])
        original[0] = 76
        check([0.2, 0.7])
        check([0.3, 0.63])
        pcurve.controlPoints[0][0] += 0.1
        check([0.3, 0.63])
        const shift = 0.05
        for (const row of surface.controlPoints) for (const point of row) point[0] += shift
        check([0.63, 0.3], 1, shift)
        const invalidSeeds = [NaN, NaN]
        assert.equal(StoredPcurveParameters.resolveMatchingDomainPcurveDomain(edge, surface, { type: 'bspline_curve' }, curve, invalidSeeds, [0.3, 0.63]), invalidSeeds)
        curve.direction[0] = 0.75
        check([0.63, 0.3], 1 / 25.4, shift)
    })
})

test('supplied pcurve trim retention preserves signed endpoints, fallback identity and diagnostic evaluation', () => {
    /** Exercises independent exact representations with matching, reversed and signed intervals. */
    function exercise(tracing) {
        let count = 0
        const range = (raw, project) => PcurveCache.resolveStoredPcurveRange({}, {}, {}, raw, [0, 1], 1, 1e-7, () => {
            count += 1
            return project(raw)
        })
        const project = (raw) => raw.slice()
        PcurveCache.withScope(() => {
            const first = range([-0, 1], project)
            assert.ok(Object.is(first[0], -0))
            first[0] = 10
            assert.ok(Object.is(range([-0, 1], project)[0], -0))
            assert.ok(Object.is(range([0, 1], project)[0], 0))
            assert.deepEqual(range([1, -0], project), [1, -0])
            assert.equal(count, tracing ? 4 : 3)
            const raw = [NaN, 1]
            assert.equal(range(raw, (input) => input), raw)
            assert.equal(range(raw, (input) => input), raw)
            assert.equal(count, tracing ? 6 : 5)
        })
    }
    exercise(PcurveCache.isProjectionTracing())
    const previous = process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
    process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = '1'
    try {
        exercise(true)
    } finally {
        if (previous === undefined) delete process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
        else process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = previous
    }
})
