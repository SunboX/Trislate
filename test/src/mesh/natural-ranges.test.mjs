import assert from 'node:assert/strict'
import test from 'node:test'
import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { NaturalRange, resolveNaturalBoundIntervals } from '../../../src/mesh/sampler/geometry/bounds/natural-bound-intervals.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const TAU = 2 * Math.PI

/** Extent of each surface in U and V, and the surface itself. */
const supports = Object.fromEntries(
    ['revolved circle', 'revolved diameter circle', 'revolved line', 'spline torus', 'spline sphere', 'spline cylinder'].map((support) => {
        const [{ surface }] = transferFaces(WireCombinations.build(support, 'patch').bytes)
        return [support, { surface, extents: surface.type === 'bspline_surface' ? [1, 1] : [TAU, TAU] }]
    })
)

/**
 * Builds a wire of straight edges in the parameter plane.
 * @param {number[]} extents Extent of the surface in U and V.
 * @param {number[][]} corners Ends of the edges as shares of both extents. The last one differs from the first one when the wire runs
 *     around the surface.
 * @returns {{chains: object[][], isReversed: boolean}} Wire with the material on its left.
 */
function wire(extents, corners) {
    const uvs = corners.map((corner) => corner.map((share, axis) => share * extents[axis]))
    const chains = uvs.slice(1).map((last, index) => {
        const first = uvs[index]
        const length = Math.hypot(last[0] - first[0], last[1] - first[1])
        const pcurve = StraightPcurve.buildOrderedPcurve(first, last, 0, length)
        return [
            { uv: first, parameter: 0, pcurve },
            { uv: last, parameter: length, pcurve }
        ]
    })
    return { chains, isReversed: false }
}

/**
 * Builds a wire around a rectangle.
 * @param {number[]} extents Extent of the surface in U and V.
 * @param {number[]} us First and last U as shares of the extent.
 * @param {number[]} vs First and last V as shares of the extent.
 * @returns {{chains: object[][], isReversed: boolean}} Counterclockwise wire.
 */
function rectangle(extents, [left, right], [low, high]) {
    return wire(extents, [
        [left, low],
        [right, low],
        [right, high],
        [left, high],
        [left, low]
    ])
}

/**
 * Turns a wire around.
 * @param {{chains: object[][], isReversed: boolean}} wire Wire.
 * @returns {{chains: object[][], isReversed: boolean}} Wire that has the material on the other side.
 */
function reverse({ chains, isReversed }) {
    return { chains: chains.toReversed().map((samples) => samples.toReversed()), isReversed }
}

/**
 * Resolves the range of a face.
 * @param {string} support Name of the surface.
 * @param {{chains: {uv: number[]}[][], isReversed: boolean}[]} wires Wires of the face.
 * @returns {{before: number[][], after: number[][]}} Range of the wires and range of the face as shares of both extents.
 */
function resolve(support, wires) {
    const { surface, extents } = supports[support]
    const uvs = wires.flatMap(({ chains }) => chains.flat().map(({ uv }) => uv))
    const before = [0, 1].map((axis) => {
        const values = uvs.map((uv) => uv[axis])
        return [Math.min(...values), Math.max(...values)]
    })
    const after = NaturalRange.resolve(before, wires, surface, 1e-7)
    return { before: relate(before, extents), after: relate(after, extents) }
}

/**
 * Relates a range to the size of the surface.
 * @param {number[][]} range Lowest and highest U and V.
 * @param {number[]} extents Extent of the surface in U and V.
 * @returns {number[][]} Rounded shares.
 */
function relate(range, extents) {
    return range.map((limits, axis) => limits.map((value) => Number((value / extents[axis]).toFixed(9))))
}

test('a wire that only cuts a hole into a closed surface leaves the whole surface', () => {
    for (const support of ['revolved circle', 'spline torus', 'spline sphere']) {
        const loop = rectangle(supports[support].extents, [0.3, 0.5], [0.2, 0.6])
        const small = rectangle(supports[support].extents, [0.7, 0.8], [0.3, 0.4])
        assert.deepEqual(
            resolve(support, [reverse(loop)]).after.map(([low, high]) => Number((high - low).toFixed(9))),
            [1, 1],
            support
        )
        assert.deepEqual(resolve(support, [{ ...loop, isReversed: true }]).after, resolve(support, [reverse(loop)]).after, support)
        assert.deepEqual(resolve(support, [reverse(small), reverse(loop)]).after, resolve(support, [reverse(loop)]).after, support)
        // The largest wire decides. A hole inside of it has the other direction.
        const enclosed = resolve(support, [loop, reverse(rectangle(supports[support].extents, [0.35, 0.4], [0.3, 0.4]))])
        assert.deepEqual(enclosed.after, enclosed.before, support)
    }
})

test('a wire on a surface with a border or with two sides at every place keeps its range', () => {
    for (const support of ['revolved line', 'revolved diameter circle', 'spline cylinder']) {
        const loop = rectangle(supports[support].extents, [0.3, 0.5], [0.2, 0.4])
        for (const wires of [[loop], [reverse(loop)]]) {
            const { before, after } = resolve(support, wires)
            assert.deepEqual(after, before, support)
        }
    }
})

test('a loop as wide as the surface keeps its range', () => {
    for (const support of ['revolved circle', 'spline torus', 'spline sphere']) {
        const loop = rectangle(supports[support].extents, [0.2, 1.2], [0.2, 0.6])
        for (const wires of [[loop], [reverse(loop)]]) {
            const { before, after } = resolve(support, wires)
            assert.deepEqual(after, before, support)
        }
    }
})

test('a wire around the surface leaves the part up to the pole on its material side', () => {
    const { extents } = supports['spline sphere']
    const ring = wire(extents, [
        [0.1, 0.4],
        [0.6, 0.45],
        [1.1, 0.4]
    ])
    // The left side of a path towards higher U has higher V.
    assert.deepEqual(resolve('spline sphere', [ring]).after, [
        [0, 1],
        [0.4, 1]
    ])
    assert.deepEqual(resolve('spline sphere', [reverse(ring)]).after, [
        [0, 1],
        [0, 0.45]
    ])
    assert.deepEqual(resolve('spline sphere', [{ ...ring, isReversed: true }]).after, [
        [0, 1],
        [0, 0.45]
    ])
    // Two rings bound a band, and a ring on a surface without poles bounds nothing.
    const other = reverse(
        wire(extents, [
            [0.1, 0.7],
            [1.1, 0.7]
        ])
    )
    for (const [support, wires] of [
        ['spline sphere', [ring, other]],
        ['spline torus', [ring]],
        ['spline cylinder', [ring]]
    ]) {
        const { before, after } = resolve(support, wires)
        assert.deepEqual(after, before, support)
    }
})

test('a circle around the axis meets the next pole in both directions', () => {
    // The profile starts at the largest distance from the axis, a quarter turn from each pole.
    const { extents } = supports['revolved diameter circle']
    for (const height of [0.1, 0.2, 0.9]) {
        const ring = wire(extents, [
            [0, height],
            [1, height]
        ])
        const [upward, downward] = [ring, reverse(ring)].map((loop) => resolve('revolved diameter circle', [loop]).after)
        const [next, previous] = height > 0.75 ? [1.25, 0.75] : [0.25, -0.25]
        assert.deepEqual(upward, [
            [0, 1],
            [height, next]
        ])
        assert.deepEqual(downward, [
            [0, 1],
            [previous, height]
        ])
        // Beyond a pole, the circle passes the same places again and shows their other side. The left of the ring becomes its right.
        const beyond = 0.5 - height
        const mirrored = wire(extents, [
            [0, beyond],
            [1, beyond]
        ])
        const [upper, lower] = [0.5 - previous, 0.5 - next]
        assert.deepEqual(resolve('revolved diameter circle', [mirrored]).after, [
            [0, 1],
            [lower, beyond]
        ])
        assert.deepEqual(resolve('revolved diameter circle', [reverse(mirrored)]).after, [
            [0, 1],
            [beyond, upper]
        ])
    }
})

test('natural seams lie in the widest gap and are blocked when no gap is left', () => {
    const natural = [
        [0, TAU],
        [0, 4]
    ]
    /**
     * Places the natural rectangle between holes that cover some shares of the first parameter.
     * @param {number[][]} us First and last share of each hole.
     * @param {boolean[]} [periodicAxes=[true, false]] Whether the surface closes in U and V.
     * @returns {{bounds: number[][], wireShifts: number[][], isBlocked: boolean}} Rectangle.
     */
    const place = (us, periodicAxes = [true, false]) =>
        resolveNaturalBoundIntervals(
            natural,
            us.map((range) => [range.map((share) => share * TAU), [0, 4]]),
            periodicAxes
        )
    const gap = place([
        [0.1, 0.3],
        [0.7, 0.9]
    ])
    assert.equal(gap.isBlocked, false)
    assert.ok(Math.abs(gap.bounds[0][0] - 0.5 * TAU) < 1e-12)
    assert.ok(Math.abs(gap.bounds[0][1] - 1.5 * TAU) < 1e-12)
    assert.deepEqual(gap.bounds[1], [0, 4])
    // Together, the holes cover everything.
    for (const us of [
        [
            [0, 0.4],
            [0.3, 0.8],
            [0.7, 1.1]
        ],
        [[0.2, 1.2]],
        [[0.2, 2.9]]
    ]) {
        assert.equal(place(us).isBlocked, true, JSON.stringify(us))
        assert.equal(place(us, [false, false]).isBlocked, false, JSON.stringify(us))
    }
})
