import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticSurfacePosition } from '../../../src/brep/surfaces/analytic/position.mjs'
import { EndpointProbeHints } from '../../../src/mesh/sampler/cylinder/endpoint-probe-hints.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'

const SQUARE_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7
const CYLINDER = { type: 'cylinder', origin: [0.3, -1.2, 0.7], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 2.5 }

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

/**
 * Accumulates squared coordinate differences in X, Y, Z order.
 * @param {number[]} first First point.
 * @param {number[]} second Second point.
 * @returns {number} Squared distance.
 */
function squaredDistance(first, second) {
    const [x, y, z] = [first[0] - second[0], first[1] - second[1], first[2] - second[2]]
    return x * x + y * y + z * z
}

/**
 * Checks the line fit in a single pass. Each probe searches the preceding endpoints with the largest
 * tolerance so far, then enlarges the tolerance by its own projection gap.
 * @param {number[][]} points First, second, penultimate and last curve points.
 * @param {number[][]} probes Their canonical UVs.
 * @param {number} precision pcurve construction precision.
 * @param {object} settings Preceding endpoints and explicit hints.
 * @returns {{savedIndex: number, savedU: number, endpointSeeds: (number[]|null)[], range: object}} Resolved hints.
 */
function referenceLookup(points, probes, precision, settings) {
    const cache = settings.endpointProjectionCache
    const precisionSquared = precision * precision > 1 ? SQUARE_COINCIDENCE_TOLERANCE : precision * precision
    const range = { exclusiveMinimum: -Infinity, inclusiveMaximum: Infinity }
    const endpointSeeds = [null, null]
    let gapSquared = SQUARE_COINCIDENCE_TOLERANCE
    let savedIndex = -1
    let savedU = 0
    for (const index of [0, 3, 1, 2]) {
        const cached = cache?.find((entry) => {
            const distance = squaredDistance(entry.point, points[index])
            const hit = distance < Math.max(precisionSquared, gapSquared)
            if (distance >= gapSquared && hit) {
                range.exclusiveMinimum = Math.max(range.exclusiveMinimum, distance)
            } else if (distance >= gapSquared) {
                range.inclusiveMaximum = Math.min(range.inclusiveMaximum, distance)
            }
            return hit
        })
        const endpoint = { 0: 0, 3: 1 }[index] ?? -1
        const seed = cache?.length ? cached?.uv : settings.endpointProjectionSeeds?.[endpoint]
        if (seed) {
            savedIndex = index
            savedU = seed[0]
            if (endpoint >= 0) {
                endpointSeeds[endpoint] = seed
            }
        }
        const gap = Math.sqrt(squaredDistance(points[index], AnalyticSurfacePosition.evaluateCylinderPosition(CYLINDER, ...probes[index])))
        gapSquared = Math.max(gapSquared, gap * gap)
    }
    return { savedIndex, savedU, endpointSeeds, range }
}

/**
 * Checks which endpoints the pcurve approximation saves after rejecting a chord.
 * @param {number[][]} points Curve points.
 * @param {number} precision pcurve construction precision.
 * @param {object} settings Preceding endpoints and explicit hints.
 * @param {(number[]|null)[]} seeds Endpoint hints found by line fitting.
 * @param {number[][]} endpoints Repaired endpoint UVs.
 * @param {boolean} recompute Whether the endpoints are projected again.
 * @returns {(number[]|null)[]} Saved starting and ending UV.
 */
function referenceContinuation(points, precision, settings, seeds, endpoints, recompute) {
    if (!recompute) {
        return seeds.map((seed, index) => (seed ? endpoints[index] : null))
    }
    if (!settings.endpointProjectionCache?.length) {
        return seeds
    }
    return [points[0], points[3]].map(
        (point) => settings.endpointProjectionCache.find((entry) => squaredDistance(entry.point, point) < precision * precision)?.uv ?? null
    )
}

test('endpoint hints follow the reference visiting order, growing tolerance and explicit seeds', () => {
    const random = createRandom(11)
    const seen = { cached: 0, seeded: 0, interior: 0, none: 0 }
    for (let round = 0; round < 3000; round += 1) {
        // A radial offset makes the projection gaps exceed the linear tolerance and grow from probe to probe.
        const offset = round % 3 === 0 ? 0 : 10 ** (-8 + 6 * random())
        const points = Array.from({ length: 4 }, () => {
            const angle = 2 * Math.PI * random()
            const radius = CYLINDER.radius + offset * random()
            return [CYLINDER.origin[0] + radius * Math.cos(angle), CYLINDER.origin[1] + radius * Math.sin(angle), 3 * random()]
        })
        const probes = points.map((point) => CylinderEndpointPcurve.projectCylinderParameters(CYLINDER, point))
        const precision = [1e-7, 1e-5, 1e-3, 0.5, 2][Math.floor(5 * random())]
        const cache = Array.from({ length: Math.floor(5 * random()) }, () => {
            const distance = precision * 2 * random() * (random() < 0.5 ? 1 : 1e-2)
            const point = points[Math.floor(4 * random())].slice()
            point[Math.floor(3 * random())] += distance
            return { point, uv: [20 * random() - 10, random() < 0.2 ? -0 : random()] }
        })
        const settings = {
            endpointProjectionCache: random() < 0.2 ? undefined : cache,
            endpointProjectionSeeds:
                random() < 0.3 ? undefined : [random() < 0.5 ? null : [-0, 1], random() < 0.5 ? null : [7 * random(), 2]]
        }
        const expected = referenceLookup(points, probes, precision, settings)
        const thresholds = settings.endpointProjectionCache?.length ? EndpointProbeHints.measureThresholds(CYLINDER, points, probes) : null
        const hints = new EndpointProbeHints(points, thresholds, precision, settings, true)
        assert.equal(hints.savedIndex, expected.savedIndex)
        assert.ok(Object.is(hints.savedU, expected.savedU))
        assert.equal(hints.endpointSeeds[0], expected.endpointSeeds[0])
        assert.equal(hints.endpointSeeds[1], expected.endpointSeeds[1])
        assert.deepEqual({ ...hints.toleranceRange }, expected.range)
        for (const recompute of [false, true]) {
            const endpoints = [probes[0], probes[3]]
            const saved = hints.resolveApproximationSeeds(recompute, endpoints)
            const reference = referenceContinuation(points, precision, settings, expected.endpointSeeds, endpoints, recompute)
            assert.equal(saved[0], reference[0])
            assert.equal(saved[1], reference[1])
        }
        const unrecorded = new EndpointProbeHints(points, thresholds, precision, settings)
        assert.equal(unrecorded.toleranceRange, null)
        assert.equal(unrecorded.savedIndex, expected.savedIndex)
        seen.cached += Boolean(thresholds) && expected.savedIndex >= 0
        seen.seeded += !thresholds && expected.savedIndex >= 0
        seen.interior += expected.savedIndex === 1 || expected.savedIndex === 2
        seen.none += expected.savedIndex < 0
    }
    for (const count of Object.values(seen)) {
        assert.ok(count > 50, JSON.stringify(seen))
    }
})

test('an earlier projection gap widens only the following lookups', () => {
    const points = [
        [2.8, -1.2, 0],
        [0.3, 1.31, 1],
        [0.3, -3.7, 2],
        [-2.2, -1.2, 3]
    ]
    const probes = points.map((point) => CylinderEndpointPcurve.projectCylinderParameters(CYLINDER, point))
    const thresholds = EndpointProbeHints.measureThresholds(CYLINDER, points, probes)
    assert.equal(thresholds[0], SQUARE_COINCIDENCE_TOLERANCE)
    // The second curve point lies 0.01 outside the cylinder and is visited third. Only the last lookup sees its gap.
    assert.ok(thresholds[2] < 1e-12)
    assert.ok(Math.abs(Math.sqrt(thresholds[3]) - 0.01) < 1e-12)
    const uv = [1, 2]
    /**
     * Places one preceding endpoint beside a probe, outside the precision and inside the second probe's gap.
     * @param {number[]} point Probe.
     * @returns {{endpointProjectionCache: {point: number[], uv: number[]}[]}} Settings with that endpoint.
     */
    function near(point) {
        return { endpointProjectionCache: [{ point: [point[0], point[1], point[2] + 0.005], uv }] }
    }
    for (const [index, saved] of [
        [0, -1],
        [3, -1],
        [1, -1],
        [2, 2]
    ]) {
        assert.equal(new EndpointProbeHints(points, thresholds, 1e-7, near(points[index])).savedIndex, saved)
    }
})
