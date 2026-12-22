import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { PlanarCurveIntersections } from '../../../src/brep/intersections/curve-intersections.mjs'
import { prepareCurveIntersectionPolygons } from '../../../src/brep/intersections/curve-intersection-polygons.mjs'
import { CurvePolygonLatticeCache } from '../../../src/brep/intersections/polygon-lattice-cache.mjs'
import { AdjacentPlanarWireHealing } from '../../../src/brep/planar/healing/adjacent-wire-healing.mjs'

/**
 * Builds a counted planar B-spline adaptor of the shape used by the adjacent wire intersector.
 * @param {number[][]} poles UV poles.
 * @param {number[]} knots Flat clamped knot vector.
 * @param {number} [degree=3] Polynomial degree.
 * @returns {{curve: object, calls: {value: number}}} Adaptor and the number of point evaluations it served.
 */
function countedBspline(poles, knots, degree = 3) {
    const descriptor = {
        type: 'bspline_curve',
        degree,
        controlPoints: poles.map((pole) => [...pole, 0]),
        knotVector: knots,
        weights: null,
        domain: [knots[degree], knots[knots.length - degree - 1]]
    }
    const calls = { value: 0 }
    const curve = {
        ...descriptor,
        value(parameter) {
            calls.value += 1
            return BsplineCurve.evaluatePoint(descriptor, parameter).slice(0, 2)
        },
        derivatives(parameter) {
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(descriptor, parameter, 2)
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
    return { curve, calls }
}

/**
 * Builds a counted line adaptor through `origin` with unit `direction`.
 * @param {number[]} origin Line origin in UV.
 * @param {number[]} direction Unit direction in UV.
 * @returns {{curve: object, calls: {value: number}}} Adaptor and its point evaluation call count.
 */
function countedLine(origin, direction) {
    const calls = { value: 0 }
    const curve = {
        type: 'line',
        origin,
        direction,
        value(parameter) {
            calls.value += 1
            return [origin[0] + parameter * direction[0], origin[1] + parameter * direction[1]]
        },
        derivatives(parameter) {
            return { point: [origin[0] + parameter * direction[0], origin[1] + parameter * direction[1]], d1: direction, d2: [0, 0] }
        }
    }
    return { curve, calls }
}

/**
 * Serializes every number with its sign of zero so deepEqual distinguishes -0 and +0.
 * @param {unknown} value Polygon descriptor or intersection result.
 * @returns {string} Exact structural spelling.
 */
function exact(value) {
    return JSON.stringify(value, (key, item) =>
        typeof item === 'number' && Object.is(item, -0) ? '-0' : typeof item === 'function' ? undefined : item
    )
}

const WAVE = countedBspline(
    [
        [0, 0],
        [1, 2],
        [2, -1],
        [3, 2.5],
        [4, -0.5],
        [5, 1.5],
        [6, 0]
    ],
    [0, 0, 0, 0, 0.2, 0.45, 0.7, 1, 1, 1, 1]
)

test('a recorded lattice yields the same polygons without evaluating the curve again', () => {
    const { curve, calls } = WAVE
    const partners = [
        countedLine([-1, 0.4], [1, 0]).curve,
        countedLine([2.5, -3], [0, 1]).curve,
        countedBspline(
            [
                [0, 1],
                [2, -2],
                [4, 3],
                [6, 1]
            ],
            [0, 0, 0, 0, 1, 1, 1, 1]
        ).curve
    ]
    const lattices = new CurvePolygonLatticeCache()
    for (const [index, partner] of partners.entries()) {
        const partnerRange = partner.type === 'line' ? [0, 8] : [0, 1]
        const start = calls.value
        const expected = prepareCurveIntersectionPolygons(curve, [0.1, 0.9], partner, partnerRange)
        const uncached = calls.value - start
        const before = calls.value
        const actual = prepareCurveIntersectionPolygons(curve, [0.1, 0.9], partner, partnerRange, 0, 1e-10, true, lattices)
        const evaluations = calls.value - before
        assert.equal(exact(actual.first), exact(expected.first))
        assert.equal(exact(actual.second), exact(expected.second))
        assert.equal(exact(actual.fullFirst()), exact(expected.fullFirst()))
        assert.equal(exact(actual.fullSecond()), exact(expected.fullSecond()))
        // The constructor evaluates every lattice node and every chord midpoint once.
        const lattice = Math.max(3, actual.firstCount) * 2 - 1
        assert.equal(evaluations, index === 0 ? uncached : uncached - lattice)
    }
})

test('refinement of one polygon never alters the lattice restored by the next pair', () => {
    const { curve } = WAVE
    const crossing = countedLine([-1, 0.4], [1, 0]).curve
    const lattices = new CurvePolygonLatticeCache()
    // The crossing line clips the wave polygon and inserts midpoints over freed lattice slots.
    const refined = prepareCurveIntersectionPolygons(curve, [0, 1], crossing, [0, 8], 0, 1e-10, true, lattices)
    const reference = prepareCurveIntersectionPolygons(curve, [0, 1], crossing, [0, 8])
    assert.equal(exact(refined.first), exact(reference.first))
    assert.ok(refined.first.points.length !== refined.firstCount + 1, 'the crossing pair refines the polygon')
    const distant = countedLine([100, 100], [0, 1]).curve
    const restored = prepareCurveIntersectionPolygons(curve, [0, 1], distant, [0, 1], 0, 1e-10, true, lattices)
    const independent = prepareCurveIntersectionPolygons(curve, [0, 1], distant, [0, 1])
    assert.equal(exact(restored.first), exact(independent.first))
    assert.equal(exact(restored.fullFirst()), exact(independent.fullFirst()))
})

test('lattice keys distinguish signed zero, interval, count and tolerance', () => {
    const lattices = new CurvePolygonLatticeCache()
    const { curve } = countedLine([0, 0], [1, 0])
    const record = (first, last, count, tolerance) => ({
        count,
        first,
        last,
        tolerance,
        points: [],
        parameters: [],
        min: [0, 0],
        max: [0, 0],
        gap: 0,
        empty: false,
        deflection: 0
    })
    const positive = record(0, 1, 20, 1e-10)
    lattices.store(curve, positive)
    assert.equal(lattices.find(curve, 20, [0, 1], 1e-10), positive)
    assert.equal(lattices.find(curve, 20, [-0, 1], 1e-10), null)
    assert.equal(lattices.find(curve, 21, [0, 1], 1e-10), null)
    assert.equal(lattices.find(curve, 20, [0, 1.5], 1e-10), null)
    assert.equal(lattices.find(curve, 20, [0, 1], 1e-9), null)
    assert.equal(lattices.find({ ...curve }, 20, [0, 1], 1e-10), null)
    const negative = record(-0, 1, 20, 1e-10)
    lattices.store(curve, negative)
    assert.equal(lattices.find(curve, 20, [-0, 1], 1e-10), negative)
    const undefinedInterval = record(NaN, 1, 20, 1e-10)
    lattices.store(curve, undefinedInterval)
    assert.equal(lattices.find(curve, 20, [NaN, 1], 1e-10), undefinedInterval)
})

test('a shared lattice cache leaves every pair intersection unchanged, including tangent zones', () => {
    const { curve } = WAVE
    const companion = countedBspline(
        [
            [0, 0.5],
            [1.5, -1],
            [3, 2.5],
            [4.5, -1],
            [6, 0.5]
        ],
        [0, 0, 0, 0, 0.5, 1, 1, 1, 1]
    ).curve
    const line = countedLine([-1, 0.6], [1, 0]).curve
    const pairs = [
        [curve, [0, 1], companion, [0, 1]],
        [companion, [0, 1], curve, [0, 1]],
        // Overlapping trims of one curve form tangent zones and recurse with smaller intervals.
        [curve, [0.1, 0.6], curve, [0.4, 0.95]],
        [curve, [0.1, 0.6], curve, [0.4, 0.95]],
        [line, [0, 8], curve, [0, 1]],
        [curve, [0, 1], line, [0, 8]]
    ]
    const lattices = new CurvePolygonLatticeCache()
    for (const [first, firstRange, second, secondRange] of pairs) {
        const expected = PlanarCurveIntersections.intersect(first, firstRange, second, secondRange)
        const actual = PlanarCurveIntersections.intersect(first, firstRange, second, secondRange, { polygonLattices: lattices })
        assert.equal(exact(actual), exact(expected))
    }
})

test('adjacent wire healing samples each edge lattice once and keeps the uncached pair intersections', () => {
    /**
     * Builds one closed forward wire of three cubic edges whose neighbours cross near their shared vertices.
     * @returns {{wire: object[], vertices: object[], calls: {value: number}[]}} Edge adaptors, shared vertices and point evaluation counters.
     */
    function buildWire() {
        const vertices = [
            { id: 1, point: [0, 0, 0], tolerance: 1e-3 },
            { id: 2, point: [6, 0, 0], tolerance: 1e-3 },
            { id: 3, point: [3, 5, 0], tolerance: 1e-3 }
        ]
        const spans = [
            [
                [-0.2, 0.1],
                [2, 0.4],
                [4, -0.4],
                [6.2, 0.1]
            ],
            [
                [6.1, -0.2],
                [5.5, 2],
                [4, 3.5],
                [3.1, 5.2]
            ],
            [
                [2.9, 5.2],
                [1.5, 3.5],
                [0.6, 2],
                [-0.1, -0.2]
            ]
        ]
        const calls = []
        const wire = spans.map((poles, index) => {
            const counted = countedBspline(poles, [0, 0, 0, 0, 1, 1, 1, 1])
            calls.push(counted.calls)
            const curve = counted.curve
            return {
                id: 10 + index,
                pcurve: curve,
                curve,
                range: [0, 1],
                reversed: false,
                vertices: [vertices[index], vertices[(index + 1) % 3]],
                // Endpoint and local-deviation checks evaluate outside the counted intersector adaptor.
                value2d: (parameter) => curve.derivatives(parameter).point,
                value3d: (parameter) => [...curve.derivatives(parameter).point, 0]
            }
        })
        return { wire, vertices, calls }
    }
    const healed = buildWire()
    const state = { scale: 1, edgeToleranceById: new Map(), vertexToleranceById: new Map(), replacedVertexIds: new Set() }
    AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances([healed.wire], { modelPrecision: 1e-3 }, state)
    assert.ok(
        healed.vertices.some((vertex) => vertex.tolerance > 1e-3),
        'the crossing neighbours enlarge a vertex tolerance'
    )
    // The same pair sequence through independent uncached intersections: closing pair first, reversed.
    const reference = buildWire()
    let uncachedPairs = 0
    for (let index = 0; index < reference.wire.length; index += 1) {
        const first = reference.wire[(index + reference.wire.length - 1) % reference.wire.length]
        const second = reference.wire[index]
        const ordered = index === 0 ? [second, first] : [first, second]
        const cached = PlanarCurveIntersections.intersect(ordered[0].curve, ordered[0].range, ordered[1].curve, ordered[1].range, {
            polygonLattices: new CurvePolygonLatticeCache()
        })
        const plain = PlanarCurveIntersections.intersect(ordered[0].curve, ordered[0].range, ordered[1].curve, ordered[1].range)
        assert.equal(exact(cached), exact(plain))
        uncachedPairs += 1
    }
    assert.equal(uncachedPairs, 3)
    // Every cubic edge has a 20-node lattice (39 point evaluation calls). The second pair of each edge restores it,
    // so the healing pass saves exactly one lattice per edge against intersections that sample per pair.
    const lattice = 2 * 20 - 1
    const healedCalls = healed.calls.map((counter) => counter.value)
    for (const counter of reference.calls) {
        counter.value = 0
    }
    for (let index = 0; index < reference.wire.length; index += 1) {
        const first = reference.wire[(index + reference.wire.length - 1) % reference.wire.length]
        const second = reference.wire[index]
        const ordered = index === 0 ? [second, first] : [first, second]
        PlanarCurveIntersections.intersect(ordered[0].curve, ordered[0].range, ordered[1].curve, ordered[1].range)
    }
    const referenceCalls = reference.calls.map((counter) => counter.value)
    for (let index = 0; index < 3; index += 1) {
        assert.equal(healedCalls[index], referenceCalls[index] - lattice, `edge ${index} restores its second lattice`)
    }
})
