import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


/** Builds a quadratic support and a trim exactly on its diagonal. */
function geometry() {
    return {
        curve: {
            type: 'bspline_curve',
            degree: 2,
            domain: [0, 1],
            knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: [
                [0, 0, 0],
                [0.5, 0.5, 0],
                [1, 1, 0.3]
            ],
            weights: null
        },
        surface: {
            type: 'bspline_surface',
            uDegree: 2,
            vDegree: 2,
            uDomain: [0, 1],
            vDomain: [0, 1],
            uKnotVector: [0, 0, 0, 1, 1, 1],
            vKnotVector: [0, 0, 0, 1, 1, 1],
            weights: null,
            controlPoints: Array.from({ length: 3 }, (_, u) =>
                Array.from({ length: 3 }, (_, v) => [u / 2, v / 2, (u === 2 ? 0.1 : 0) + (v === 2 ? 0.2 : 0)])
            )
        }
    }
}

test('generated pcurves share exact structural inputs only inside their synchronous operation', () => {
    const { curve, surface } = geometry()
    let calls = 0
    /** Supplies mutable data and reference hidden endpoint-cache metadata. */
    const generate = () => {
        calls += 1
        const result = {
            controlPoints: [
                [0, 0, 0],
                [1, 1, 0]
            ]
        }
        Object.defineProperty(result, 'endpointLineProjectionState', {
            value: {
                probes: [
                    [0, 0],
                    [1, 1]
                ]
            },
            configurable: true
        })
        Object.defineProperty(result, 'projectionEndpointUvs', {
            value: Object.freeze([Object.freeze([0, 0]), Object.freeze([1, 1])])
        })
        return result
    }
    /** Calls the factory as separate bounding and meshing descriptor consumers would. */
    const request = () => PcurveCache.resolveBsplinePcurve(structuredClone(curve), structuredClone(surface), {}, generate)
    PcurveCache.withScope(() => {
        const first = request()
        first.controlPoints[0][0] = 123
        first.endpointLineProjectionState.probes[0][0] = 456
        const second = PcurveCache.withScope(request)
        assert.equal(calls, 1)
        assert.deepEqual(second.controlPoints[0], [0, 0, 0])
        assert.deepEqual(second.endpointLineProjectionState.probes[0], [0, 0])
        assert.equal(Object.getOwnPropertyDescriptor(second, 'endpointLineProjectionState').enumerable, false)
        assert.equal(Object.isFrozen(second.projectionEndpointUvs), true)
        assert.equal(Object.isFrozen(second.projectionEndpointUvs[0]), true)
    })
    request()
    request()
    assert.equal(calls, 3)
    assert.throws(() =>
        PcurveCache.withScope(() => {
            throw new Error('stop')
        })
    )
    request()
    assert.equal(calls, 4)
})

test('pcurve cache separates changed geometry, exact parameters, working precision, direction and seeds', () => {
    const { curve, surface } = geometry()
    let calls = 0
    /** Counts actual reconstructions. */
    const generate = () => ({ number: ++calls })
    PcurveCache.withScope(() => {
        /** Requests a reconstruction with independently variable options. */
        const request = (options = {}) => PcurveCache.resolveBsplinePcurve(curve, surface, options, generate)
        request()
        for (const options of [
            { lengthUnitScale: 0.1 },
            { modelPrecision: 1e-7 },
            { workingModelPrecision: 1e-6 },
            { repairPrecision: 1e-6 },
            { reverseProjectionWalk: true },
            {
                endpointProjectionSeeds: [
                    [0, 0],
                    [1, 1]
                ]
            },
            {
                endpointProjectionSeeds: [
                    [-0, 0],
                    [1, 1]
                ]
            }
        ]) {
            const count = calls
            const result = request(options)
            assert.equal(calls, count + 1)
            assert.deepEqual(request(structuredClone(options)), result)
            assert.equal(calls, count + 1)
        }
        const count = calls
        curve.controlPoints[1][0] += Number.EPSILON
        request()
        surface.controlPoints[1][1][2] += Number.EPSILON
        request()
        curve.domain[0] = -0
        request()
        assert.equal(calls, count + 3)
    })
})

test('diagnostics and foreign descriptor hooks remain uncached', () => {
    const { curve, surface } = geometry()
    let calls = 0
    /** Counts projections without invoking descriptor hooks. */
    const generate = () => ({ number: ++calls })
    PcurveCache.withScope(() => {
        for (let iteration = 0; iteration < 2; iteration += 1) {
            PcurveCache.resolveBsplinePcurve(curve, surface, { onNewtonTrace() {} }, generate)
            PcurveCache.resolveBsplinePcurve(
                {
                    ...curve,
                    toJSON() {
                        throw new Error('must not run')
                    }
                },
                surface,
                {},
                generate
            )
        }
        assert.equal(calls, 4)
    })
})

test('cached pcurve generation preserves every coefficient and raw endpoint probe across working units', () => {
    const { curve, surface } = geometry()
    for (const lengthUnitScale of [1, 0.1, 25.4]) {
        for (const reverseProjectionWalk of [false, true]) {
            const options = { lengthUnitScale, reverseProjectionWalk, modelPrecision: 1e-7 }
            const expected = PcurveApproximation.build(curve, surface, options)
            PcurveCache.withScope(() => {
                for (let repeat = 0; repeat < 3; repeat += 1) {
                    const actual = PcurveApproximation.build(
                        structuredClone(curve),
                        structuredClone(surface),
                        options
                    )
                    assert.deepEqual(actual, expected)
                    assert.deepEqual(actual.endpointLineProjectionState, expected.endpointLineProjectionState)
                    actual.controlPoints[0].fill(999)
                    actual.endpointLineProjectionState.probes[0].fill(999)
                }
            })
        }
    }
})

test('cache signatures distinguish sparse endpoint seeds and bypass numeric accessors without reading them', () => {
    const { curve, surface } = geometry()
    let calls = 0
    /** Counts pure reconstruction requests. */
    const generate = () => ({ number: ++calls })
    PcurveCache.withScope(() => {
        PcurveCache.resolveBsplinePcurve(curve, surface, { endpointProjectionSeeds: new Array(2) }, generate)
        PcurveCache.resolveBsplinePcurve(curve, surface, { endpointProjectionSeeds: [null, null] }, generate)
        PcurveCache.resolveBsplinePcurve(curve, surface, { endpointProjectionSeeds: [undefined, undefined] }, generate)
        assert.equal(calls, 3)
        const seeds = []
        Object.defineProperty(seeds, 0, {
            get() {
                throw new Error('cache must not invoke numeric accessors')
            }
        })
        for (let repeat = 0; repeat < 2; repeat += 1) {
            PcurveCache.resolveBsplinePcurve(curve, surface, { endpointProjectionSeeds: seeds }, generate)
        }
        assert.equal(calls, 5)
    })
})

test('analytic pcurve domains and transfer precision remain distinct cache inputs', () => {
    const surface = { type: 'bspline_surface', uDomain: [0, 1], vDomain: [0, 1] }
    const curve = { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0] }
    let builds = 0
    /** Returns an independent pcurve to expose reconstruction and key separation. */
    const generate = () => ({ type: 'line', domain: [0, 1], origin: [++builds, 0], direction: [1, 0] })
    PcurveCache.withScope(() => {
        const first = PcurveCache.resolveBsplinePcurve(curve, surface, {}, generate, [[0, 1], 1, 1e-7, 1e-7])
        const repeated = PcurveCache.resolveBsplinePcurve(curve, surface, {}, generate, [[0, 1], 1, 1e-7, 1e-7])
        assert.deepEqual(repeated, first)
        assert.notEqual(repeated, first)
        PcurveCache.resolveBsplinePcurve(curve, surface, {}, generate, [[0, 2], 1, 1e-7, 1e-7])
        PcurveCache.resolveBsplinePcurve(curve, surface, {}, generate, [[0, 1], 25.4, 1e-7, 1e-7])
        PcurveCache.resolveBsplinePcurve(curve, surface, {}, generate, [[0, 1], 1, 1e-6, 1e-7])
        PcurveCache.resolveBsplinePcurve(curve, surface, {}, generate, [[0, 1], 1, 1e-7, 1e-6])
        assert.equal(builds, 5)
        PcurveCache.resolveBsplinePcurve(curve, surface, { debugNewton: true }, generate, [[0, 1], 1, 1e-7, 1e-7])
        assert.equal(builds, 6, 'Requested analytic diagnostics must execute the original projection')
    })
})

test('many small pcurves remain retained within the operation storage budget', () => {
    const surface = { type: 'bspline_surface', uDomain: [0, 1], vDomain: [0, 1] }
    let builds = 0
    /** Produces a fresh minimal pcurve for each uncached descriptor. */
    const generate = () => { builds += 1; return { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0], domain: [0, 1] } }
    /** Looks up a structurally distinct curve without changing the support. */
    const lookup = (coordinate) => PcurveCache.resolveBsplinePcurve({ type: 'line', origin: [coordinate, 0, 0], direction: [1, 0, 0] }, surface, {}, generate)
    PcurveCache.withScope(() => {
        for (let coordinate = 0; coordinate < 4096; coordinate += 1) lookup(coordinate)
        const afterFill = builds
        lookup(0)
        lookup(4096)
        assert.equal(builds, afterFill + 1)
        lookup(4095)
        lookup(0)
        assert.equal(builds, afterFill + 1, 'One new entry must not flush the rest of the active geometry cache')
        lookup(1)
        assert.equal(builds, afterFill + 1, 'A fixed curve count must not discard a small retained representation')
    })
})
