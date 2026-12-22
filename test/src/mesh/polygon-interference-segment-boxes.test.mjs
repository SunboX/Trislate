import { PolygonInterference } from '../../../src/brep/topology/faces/polygon-interference.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

/**
 * Creates a deterministic generator of doubles in [0, 1) so every run builds the same polygons.
 * @param {number} seed Unsigned 32-bit start state.
 * @returns {() => number} Mulberry32 generator.
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let value = state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * Builds a wandering code-owned polygon; small steps keep neighbouring polygons close enough to interfere.
 * @param {() => number} random Deterministic generator.
 * @param {number} count Number of points.
 * @param {number} step Largest coordinate change between consecutive points.
 * @returns {number[][]} UV points.
 */
function wander(random, count, step) {
    const points = []
    let u = random() * 2 - 1
    let v = random() * 2 - 1
    for (let index = 0; index < count; index += 1) {
        points.push([u, v])
        // Repeat a point now and then so zero-length segments reach the segment-box filter.
        if (random() > 0.1) {
            u += (random() * 2 - 1) * step
            v += (random() * 2 - 1) * step
        }
    }
    return points
}

/**
 * Computes the whole-polygon 2D bounding box that curve intersection polygons pass as `bounds`.
 * @param {number[][]} points UV points.
 * @param {number} gap Stored box gap.
 * @returns {{min: number[], max: number[], gap: number, void: boolean}} Box descriptor.
 */
function boundsOf(points, gap) {
    const box = {
        min: [Infinity, Infinity],
        max: [-Infinity, -Infinity],
        gap,
        void: points.length === 0
    }
    for (const point of points) {
        for (let axis = 0; axis < 2; axis += 1) {
            box.min[axis] = Math.min(box.min[axis], point[axis])
            box.max[axis] = Math.max(box.max[axis], point[axis])
        }
    }
    return box
}

/**
 * Serializes a result with exact number bits, so -0, NaN and the last ulp all take part in the comparison.
 * @param {unknown} value Interference result or nested value.
 * @returns {string} Canonical text.
 */
function exactText(value) {
    return JSON.stringify(value, (key, entry) => {
        if (typeof entry !== 'number') {
            return entry
        }
        const bits = new BigUint64Array(new Float64Array([entry]).buffer)[0]
        return `f64:${bits.toString(16)}`
    })
}

/**
 * Runs the structurally varied polygon pairs whose reference results are pinned below.
 * @returns {string[]} One canonical result text per case, in case order.
 */
function runVariedCases() {
    const random = createRandom(0x51ed270b)
    const texts = []
    for (let round = 0; round < 160; round += 1) {
        // Sizes cross the initial 64-slot scratch in both directions, so growth and stale slots are exercised.
        const firstCount = [0, 1, 2, 3, 7, 40, 70, 150][round % 8]
        const secondCount = [150, 3, 0, 1, 2, 66, 9, 31][(round * 3 + (round >> 3)) % 8]
        const step = [0.02, 0.2, 1][round % 3]
        const firstPoints = wander(random, firstCount, step)
        const secondPoints = wander(random, secondCount, step)
        if (round % 11 === 5 && firstPoints.length > 2) {
            firstPoints[1] = [NaN, firstPoints[1][1]]
        }
        if (round % 13 === 7 && secondPoints.length > 1) {
            secondPoints[secondPoints.length - 1] = [NaN, NaN]
        }
        const firstDeflection = [0, 1e-3, 0.05, -0.02, undefined][round % 5]
        const secondDeflection = [0.01, 0, undefined, 0.3][round % 4]
        const first = {
            points: firstPoints,
            deflection: firstDeflection,
            closed: round % 6 === 0
        }
        const second = {
            points: secondPoints,
            deflection: secondDeflection,
            closed: false
        }
        if (round % 2 === 0) {
            first.bounds = boundsOf(firstPoints, Math.abs(firstDeflection ?? 0) * 1.5)
            second.bounds = boundsOf(secondPoints, Math.abs(secondDeflection ?? 0) * 1.5)
        }
        texts.push(exactText(PolygonInterference.compute(first, second)))
        // Self interference reads the same polygon as both operands and starts at firstIndex + 1.
        texts.push(exactText(PolygonInterference.compute(first)))
    }
    return texts
}

// SHA-256 over runVariedCases() joined by newlines, produced by the per-segment
// Builds independent 2D bounding boxes to check the reusable workspace.
const REFERENCE_DIGEST = '280b7d3699d232db52484e18b17377063f8e263ce159457ad08c8f278e9ca125'

test('reusable segment bounds agree with separate bounding boxes across varied polygon pairs', () => {
    const texts = runVariedCases()
    assert.equal(texts.length, 320)
    // The pinned digest only proves something when the cases produce interference.
    assert.ok(texts.filter((text) => text.includes('segmentIndex')).length > 40)
    assert.equal(createHash('sha256').update(texts.join('\n')).digest('hex'), REFERENCE_DIGEST)
})

test('a large call does not leave stale segment boxes for a later smaller call', () => {
    const random = createRandom(7)
    /**
     * Builds the small polygon pair used after the large call.
     * @returns {object[]} Polygon descriptors for the small call.
     */
    const small = () => [
        {
            points: [
                [0, 0],
                [2, 0],
                [2, 2]
            ],
            deflection: 0
        },
        {
            points: [
                [1, -1],
                [1, 1],
                [3, 1]
            ],
            deflection: 0
        }
    ]
    const before = exactText(PolygonInterference.compute(...small()))
    PolygonInterference.compute(
        { points: wander(random, 400, 0.5), deflection: 0.1 },
        { points: wander(random, 500, 0.5), deflection: 0.1 }
    )
    assert.equal(exactText(PolygonInterference.compute(...small())), before)
    assert.equal(PolygonInterference.compute(...small()).sectionPoints.length, 2)
})

test('segment boxes separated by exactly the summed gaps still reach the segment test', () => {
    // Box exclusion is strict. An offset of 0.5 equals the sum of the two 0.25 gaps and remains a candidate.
    const touching = PolygonInterference.compute(
        {
            points: [
                [0, 0],
                [1, 0]
            ],
            deflection: 0.25
        },
        {
            points: [
                [0, 0.5],
                [1, 0.5]
            ],
            deflection: 0.25
        }
    )
    const separated = PolygonInterference.compute(
        {
            points: [
                [0, 0],
                [1, 0]
            ],
            deflection: 0.25
        },
        {
            points: [
                [0, 0.75],
                [1, 0.75]
            ],
            deflection: 0.25
        }
    )
    assert.equal(touching.tangentZones.length, 1)
    assert.deepEqual(separated, { sectionPoints: [], tangentZones: [] })
})

test('degenerate polygons return an empty interference', () => {
    const empty = { sectionPoints: [], tangentZones: [] }
    assert.deepEqual(PolygonInterference.compute({ points: [], deflection: 0 }, { points: [], deflection: 0 }), empty)
    assert.deepEqual(
        PolygonInterference.compute(
            { points: [[0, 0]], deflection: 0 },
            {
                points: [
                    [0, 0],
                    [1, 1]
                ],
                deflection: 0
            }
        ),
        empty
    )
    assert.deepEqual(
        PolygonInterference.compute(
            {
                points: [
                    [NaN, NaN],
                    [NaN, NaN]
                ],
                deflection: 0
            },
            {
                points: [
                    [0, 0],
                    [1, 1]
                ],
                deflection: 0
            }
        ),
        empty
    )
    assert.deepEqual(
        PolygonInterference.compute({
            points: [
                [0, 0],
                [1, 1]
            ],
            deflection: 0
        }),
        empty
    )
})
