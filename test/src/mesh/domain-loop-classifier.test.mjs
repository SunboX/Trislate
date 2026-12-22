import assert from 'node:assert/strict'
import test from 'node:test'
import { DomainLoopClassifier } from '../../../src/mesh/sampler/bspline/refinement/domain-loop-classifier.mjs'
import { PlanarGeometry } from '../../../src/mesh/sampler/planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'

/**
 * Produces a repeatable pseudo-random sequence without fixture data.
 * @param {number} seed Initial state.
 * @returns {() => number} Generator of values in [0, 1).
 */
function randomSource(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 2 ** 32
    }
}

/**
 * The former refinement domain predicate over an outer loop and inner loops.
 * @param {number[]} uv Query point.
 * @param {number[][]} outer Outer loop.
 * @param {number[][][]} inner Inner loops.
 * @returns {boolean} Whether the point belongs to the domain.
 */
function referenceContains(uv, outer, inner) {
    return (
        PlanarGeometry.pointInsidePolygon(uv, outer) &&
        !inner.some((loop) => PlanarGeometry.pointInsidePolygon(uv, loop) || StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, loop))
    )
}

/**
 * The former refinement boundary predicate over an outer loop and inner loops.
 * @param {number[]} uv Query point.
 * @param {number[][]} outer Outer loop.
 * @param {number[][][]} inner Inner loops.
 * @returns {boolean} Whether a loop edge holds the point.
 */
function referenceBoundary(uv, outer, inner) {
    return StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, outer) || inner.some((loop) => StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, loop))
}

/**
 * The former range-splitter node predicate: strictly inside the outer loop and strictly outside every hole.
 * @param {number[]} uv Query point.
 * @param {number[][]} outer Outer loop.
 * @param {number[][][]} inner Inner loops.
 * @returns {boolean} Whether the point is an interior node.
 */
function referenceStrictlyContains(uv, outer, inner) {
    return !StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, outer) && referenceContains(uv, outer, inner)
}

/**
 * Builds query points on, near and away from every loop node and edge.
 * @param {number[][][]} loops Loops whose features are probed.
 * @param {() => number} random Pseudo-random source.
 * @param {number} scale Coordinate scale of the loops.
 * @returns {number[][]} Query points.
 */
function probes(loops, random, scale) {
    const points = []
    for (const loop of loops) {
        for (let index = 0; index < loop.length; index += 1) {
            const start = loop[index]
            const end = loop[(index + 1) % loop.length]
            const t = random()
            const onEdge = [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t]
            points.push(start.slice(), onEdge)
            for (const offset of [1e-9, 1.0000001e-9, 1e-7 * scale, 1e-3 * scale]) {
                points.push([onEdge[0] + offset, onEdge[1]], [onEdge[0], onEdge[1] - offset], [start[0] - offset, start[1] + offset])
            }
            // Same height as a node, the case that decides a crossing.
            points.push([start[0] + (random() - 0.5) * scale, start[1]])
        }
    }
    for (let index = 0; index < 400; index += 1) {
        points.push([(random() * 1.4 - 0.2) * scale, (random() * 1.4 - 0.2) * scale])
    }
    points.push([NaN, 0.5 * scale], [0.5 * scale, NaN], [Infinity, 0.5 * scale], [0.5 * scale, -Infinity], [-0, -0])
    return points
}

/**
 * Asserts that the classifier answers both predicates like the reference over the probes.
 * @param {number[][]} outer Outer loop.
 * @param {number[][][]} inner Inner loops.
 * @param {number[][]} points Query points.
 * @returns {void}
 */
function assertEquivalent(outer, inner, points) {
    const classifier = new DomainLoopClassifier(outer, inner)
    for (const point of points) {
        assert.equal(classifier.containsUv(point), referenceContains(point, outer, inner), `containsUv(${point})`)
        assert.equal(classifier.boundaryContainsUv(point), referenceBoundary(point, outer, inner), `boundaryContainsUv(${point})`)
        const strict = referenceStrictlyContains(point, outer, inner)
        assert.equal(classifier.strictlyContainsUv(point), strict, `strictlyContainsUv(${point})`)
    }
}

test('the slab classifier answers like the polygon predicates on star loops with holes at several scales', () => {
    const random = randomSource(99)
    for (const scale of [1e-6, 1, 1e4]) {
        for (const count of [3, 7, 40, 300]) {
            const outer = Array.from({ length: count }, (_, index) => {
                const angle = (2 * Math.PI * index) / count
                const radius = (0.3 + 0.2 * random()) * scale
                return [0.5 * scale + radius * Math.cos(angle), 0.5 * scale + radius * Math.sin(angle)]
            })
            const inner = [
                [
                    [0.45 * scale, 0.45 * scale],
                    [0.45 * scale, 0.55 * scale],
                    [0.55 * scale, 0.55 * scale],
                    [0.55 * scale, 0.45 * scale]
                ]
            ]
            assertEquivalent(outer, inner, probes([outer, ...inner], random, scale))
        }
    }
})

test('the slab classifier keeps parity on combs, horizontal and zero-length edges and repeated nodes', () => {
    const random = randomSource(5)
    const comb = [[0, 0]]
    for (let tooth = 0; tooth < 60; tooth += 1) {
        // Each tooth spans the whole height, the worst case for a slab index.
        comb.push([tooth + 0.2, 0], [tooth + 0.2, 10], [tooth + 0.6, 10], [tooth + 0.6, 0.5], [tooth + 0.6, 0.5])
    }
    comb.push([61, 0], [61, -1], [0, -1])
    assertEquivalent(comb, [], probes([comb], random, 60))
    const flat = [
        [0, 1],
        [2, 1],
        [2, 1],
        [3, 1]
    ]
    assertEquivalent(flat, [], probes([flat], random, 3))
})

test('the slab classifier handles empty, degenerate and non-finite loops like the polygon predicates', () => {
    const random = randomSource(17)
    const points = probes([[[0, 0], [1, 1]]], random, 1)
    assertEquivalent([], [], points)
    assertEquivalent([[0.5, 0.5]], [], points)
    assertEquivalent([[0, 0], [1, 1]], [], points)
    assertEquivalent([[0, 0], [1, 0], [1, Infinity]], [[[0.2, 0.2], [0.3, NaN], [0.4, 0.2]]], points)
    assertEquivalent([[0, 0], [1, 0], [1, 1], [0, 1]], [[]], points)
})

test('the wrapped polygon boundary test visits the same edges as the remainder form', () => {
    const random = randomSource(23)
    /**
     * The former boundary test with a remainder per edge.
     * @param {number[]} point Query point.
     * @param {number[][]} polygon Loop.
     * @returns {boolean} Whether a loop edge holds the point.
     */
    const remainderForm = (point, polygon) => {
        for (let index = 0; index < polygon.length; index += 1) {
            if (PlanarGeometry.pointOnSegment2D(point, polygon[index], polygon[(index + 1) % polygon.length])) {
                return true
            }
        }
        return false
    }
    const loops = [[], [[0.5, 0.5]], [[0, 0], [1, 1]], Array.from({ length: 25 }, () => [random(), random()])]
    for (const loop of loops) {
        for (const point of probes([loop.length ? loop : [[0, 0]]], random, 1)) {
            assert.equal(StructuredBsplinePolygon.pointOnPolygonBoundary2D(point, loop), remainderForm(point, loop))
        }
    }
})

