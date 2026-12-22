import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { resolvePlanarBsplineBounds } from '../../../src/brep/planar/geometry/bspline-bounds.mjs'
import { createPlanarWireClassifier } from '../../../src/brep/planar/wires/wire-classifier.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePath = REFERENCE_DIAGNOSTIC_MODULE
const referenceReady = require(referencePath)({ print: () => {}, printErr: () => {} })

/** Builds equivalent expanded JavaScript and unique-knot reference descriptors. */
function descriptors(degree, points, knots, multiplicities, weights = null, periodic = false) {
    const knotVector = knots.flatMap((value, index) => Array(multiplicities[index]).fill(value))
    const domain = periodic ? [knots[0], knots.at(-1)] : [knotVector[degree], knotVector[points.length]]
    return {
        reference: { degree, controlPoints: points, knots, multiplicities, weights, periodic, domain },
        source: { type: 'bspline_curve', degree, controlPoints: points.map((point) => [...point, 0]), knotVector, weights, periodic, domain }
    }
}

test('reference trimmed B-spline bounds use the trimmed control hull for arbitrary polynomial and rational curves', async () => {
    const reference = await referenceReady
    const points = [[-2, 1], [0, 4], [2, -3], [5, 2], [7, -2], [8, 3], [9, 0]]
    for (const weights of [null, Array(7).fill(1.3), [1, 0.7, 2.1, 1.3, 0.8, 2, 1]]) {
        const curve = descriptors(3, points, [0, 0.2, 0.65, 1], [4, 1, 2, 4], weights)
        for (const [first, last] of [[0, 1], [0.13, 0.84], [0.2, 0.65], [-1, 0.42], [0.6, 3], [2, 3]]) {
            const expected = reference.TracePlanarCurveProjection({ curve: curve.reference, point: [0, 0], lower: first, upper: last, traceBounds: true })
            assert.equal(expected.success, true)
            assert.deepEqual(resolvePlanarBsplineBounds(curve.source, first, last), expected.bounds)
        }
    }
})

test('reference periodic control hulls retain origin rotation and endpoint knot insertion', async () => {
    const reference = await referenceReady
    const points = [[0.3, 2.1], [-1.7, 0.1], [0.8, -2.2], [2.3, -0.2]]
    for (const degree of [2, 3]) {
        for (const weights of [null, [0.8, 1.3, 2.1, 0.7]]) {
            const curve = descriptors(degree, points, [0, 1, 2, 3, 4], [1, 1, 1, 1, 1], weights, true)
            for (const [first, last] of [[0, 4], [0.13, 3.7], [0, 2.15], [1.2, 4], [1, 3], [2, 2.2], [0, 0], [2.2, 2.2], [4, 4]]) {
                const expected = reference.TracePlanarCurveProjection({ curve: curve.reference, point: [0, 0], lower: first, upper: last, traceBounds: true })
                assert.equal(expected.success, true)
                assert.deepEqual(resolvePlanarBsplineBounds(curve.source, first, last), expected.bounds, JSON.stringify({ degree, weights, first, last }))
            }
        }
    }
})

test('reference bounds handle unclamped knots, singleton ranges, near-knot trims and affine parameter domains', async () => {
    const reference = await referenceReady
    for (const weights of [null, [0.8, 1.3, 2.1, 0.7]]) {
        for (const [offset, scale] of [[0, 1], [-2.3, 0.7], [1e5, 137]]) {
            const curve = descriptors(2, [[0.3, 2.1], [-1.7, 0.1], [0.8, -2.2], [2.3, -0.2]],
                [0, 1, 2, 3, 4].map((value) => offset + scale * value), [2, 1, 1, 1, 2], weights)
            for (const range of [[1, 2], [1.1, 2.9], [0.3, 2.4], [2, 5], [1, 1], [2.2, 2.2], [0, 0], [4, 4], [1 + 1e-10, 2 - 1e-10], [2, 2 + 1e-10]]) {
                const [first, last] = range.map((value) => offset + scale * value)
                const expected = reference.TracePlanarCurveProjection({ curve: curve.reference, point: [0, 0], lower: first, upper: last, traceBounds: true })
                assert.equal(expected.success, true)
                assert.deepEqual(resolvePlanarBsplineBounds(curve.source, first, last), expected.bounds)
            }
        }
    }
})

test('reference control hull bounds match a deterministic sweep of degrees and knot multiplicities', async () => {
    const reference = await referenceReady
    let seed = 42917
    /** Generates reproducible code-owned geometry independently of bundled CAD models. */
    function random() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed / 4294967296
    }
    for (let index = 0; index < 2400; index += 1) {
        const degree = 1 + index % 7
        const periodic = index % 3 === 0
        const knotCount = periodic ? degree + 3 : 2 + index % 6
        const knots = Array.from({ length: knotCount }, (_, position) => position / (knotCount - 1))
        const mults = knots.map((_, position) => !periodic && (position === 0 || position === knotCount - 1)
            ? degree + 1 : 1 + Math.floor(random() * degree))
        if (periodic) {
            mults[knotCount - 1] = mults[0]
        }
        const count = mults.reduce((sum, value) => sum + value, 0) - (periodic ? mults[0] : degree + 1)
        const points = Array.from({ length: count }, () => [(random() - 0.5) * 20, (random() - 0.5) * 20])
        const weights = index % 4 === 0 ? null : index % 4 === 1 ? Array(count).fill(1.3) : Array.from({ length: count }, () => 0.1 + random() * 3)
        const curve = descriptors(degree, points, knots, mults, weights, periodic)
        const first = index % 5 === 0 ? 0 : random()
        const last = index % 7 === 0 ? 1 : random()
        const lower = Math.min(first, last)
        const upper = Math.max(first, last)
        const expected = reference.TracePlanarCurveProjection({ curve: curve.reference, point: [0, 0], lower, upper, traceBounds: true })
        assert.equal(expected.success, true)
        assert.deepEqual(resolvePlanarBsplineBounds(curve.source, lower, upper), expected.bounds, `case ${index}`)
    }
})

test('invalid B-spline bounds are rejected without mutating the caller descriptor', () => {
    const curve = descriptors(2, [[0, 0], [1, 3], [2, 0]], [0, 1], [3, 3]).source
    const before = structuredClone(curve)
    assert.equal(resolvePlanarBsplineBounds(curve, 0.7, 0.3), null)
    assert.equal(resolvePlanarBsplineBounds({ ...curve, periodic: true }, 0, 1), null)
    assert.equal(resolvePlanarBsplineBounds({ ...curve, weights: [1, 0, 1] }, 0, 1), null)
    assert.equal(resolvePlanarBsplineBounds(curve, NaN, 1), null)
    assert.equal(resolvePlanarBsplineBounds(curve, 1, 2), null)
    resolvePlanarBsplineBounds(curve, 0.1, 0.8)
    assert.deepEqual(curve, before)
})

test('planar wire classification uses reference spline hull bounds while retaining its sampled infinity extent', async () => {
    const reference = await referenceReady
    const curve = descriptors(2, [[0, 0], [1, 6], [2, 0]], [0, 1], [3, 3])
    const expected = reference.TracePlanarCurveProjection({ curve: curve.reference, point: [0, 0], lower: 0.1, upper: 0.9, traceBounds: true })
    for (const reversed of [false, true]) {
        const spline = { curveType: 'bspline_curve', curve: curve.source, range: [0.1, 0.9], reversed,
            value2d: (parameter) => [2 * parameter, 12 * parameter * (1 - parameter)] }
        const end = spline.value2d(reversed ? 0.1 : 0.9)
        const start = spline.value2d(reversed ? 0.9 : 0.1)
        const closing = { curveType: 'line', range: [0, 1], reversed: false,
            value2d: (parameter) => end.map((value, axis) => value + parameter * (start[axis] - value)) }
        const classifier = createPlanarWireClassifier([spline, closing])
        assert.deepEqual(classifier.bounds, expected.bounds)
        assert.deepEqual(classifier.min, [0, 0])
        assert.ok(classifier.max[1] < 3.001 && classifier.max[1] > 2.9)
        assert.ok(classifier.bounds.max[1] > 4.9)
    }
})
