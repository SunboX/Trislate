import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StandaloneCurveSampling } from '../../../src/mesh/sampler/standalone-curve-sampler.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { transferParametricEdge } from '../../../src/brep/transfer/parametric-edge-transfer.mjs'
import { resolveClosedBsplineSeam } from '../../../src/brep/curves/closed-curve-transfer.mjs'
import { createClosedBsplineTrimFixture } from '../helpers/closed-bspline-trim-fixture.mjs'

/**
 * Measures distance in document coordinates.
 * @param {number[]} a First point.
 * @param {number[]} b Second point.
 * @returns {number} Euclidean distance in the STEP length unit.
 */
function distance(a, b) {
    return Math.hypot(...a.map((value, axis) => value - b[axis]))
}

/**
 * Resolves the spline occurrence before planar intersection repair.
 * @param {string} source Generated STEP document with one closed trim.
 * @returns {object} Transferred spline edge.
 */
function faceEdge(source) {
    const doc = StepEntityLinker.link(parseStep(source))
    const topology = PlanarTopology.build(doc, doc.entities.get(9), { fixPlanarIntersections: false })
    return topology.faces[0].bounds[0].edges.find((edge) => edge.id === 17)
}

test('trimmed closed splines keep their directed vertices and source knot spans across the origin', () => {
    for (const sameSense of [true, false]) {
        for (const gap of [0, 1e-5]) {
            for (const weights of [null, [2, 0.5, 3, 4]]) {
                const { source, curve, points } = createClosedBsplineTrimFixture(gap, sameSense, { weights })
                const edge = faceEdge(source)
                const transferred = AnalyticGeometry.describeCurve(edge.curve)
                const [first, last] = edge.transferredParameterRange
                assert.ok(Math.abs(first - 0.8) < 1e-12 && Math.abs(last - 1.3) < 1e-12)
                assert.deepEqual([edge.start, edge.end], points)
                assert.equal(edge.curveMatchesEdgeOrientation, sameSense)
                assert.ok(edge.transferredVertexTolerances.every((value) => value < 1e-12))
                for (let i = 0; i <= 100; i++) {
                    const u = first + ((last - first) * i) / 100
                    const original = BsplineCurve.evaluatePoint(curve, u > 1 ? u - 1 : u)
                    assert.ok(distance(BsplineCurve.evaluatePoint(transferred, u), original) <= gap + 1e-12)
                }
            }
        }
    }
})

test('a clamped trim can use either geometrically coincident seam endpoint', () => {
    const gap = 1e-5
    for (const [parameters, wanted] of [
        [[0.99999, 0.3], [0, 0.3]],
        [[0.8, 0.00001], [0.8, 1]]
    ]) {
        const edge = faceEdge(createClosedBsplineTrimFixture(gap, true, { parameters }).source)
        assert.ok(edge.transferredParameterRange.every((value, i) => Math.abs(value - wanted[i]) < 1e-10))
        assert.ok(edge.transferredVertexTolerances.every((value) => value <= 1e-3))
    }
})

test('periodic and tolerance-closed spans retain STEP endpoints across working unit conversions', () => {
    for (const closed of [false, true]) {
        const fixture = createClosedBsplineTrimFixture(closed ? 0 : 1e-5, false)
        const source = closed ? fixture.source.replace('.UNSPECIFIED.,.F.,.F.', '.UNSPECIFIED.,.T.,.F.') : fixture.source
        const edge = faceEdge(source)
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        assert.equal(curve.periodic === true, closed)
        const sourceDoc = StepEntityLinker.link(parseStep(source))
        const original = AnalyticGeometry.describeCurve(sourceDoc.entities.get(29))
        for (const scale of [1, 0.001, 1 / 25.4]) {
            const settings = { lengthUnitScale: scale, modelPrecision: 1e-3 }
            const unbound = { ...edge, curve: sourceDoc.entities.get(29), transferredParameterRange: undefined }
            const transfer = transferParametricEdge(unbound, settings, original)
            assert.ok(transfer.range[0] < 1 && transfer.range[1] > 1)
            const ends = transfer.range.toReversed().map((u) => transfer.value3d(u).map((value) => value / scale))
            assert.ok(ends.every((point, i) => distance(point, fixture.points[i]) < settings.modelPrecision))
            assert.equal(transfer.curve.periodic === true, closed)
        }
    }
})

test('two distinct trim vertices near the seam retain the short crossing arc', () => {
    const { source, curve } = createClosedBsplineTrimFixture(0, true, { parameters: [0.99999, 0.00001] })
    const edge = faceEdge(source)
    const [first, last] = edge.transferredParameterRange
    assert.ok(Math.abs(last - first - 0.00002) < 1e-10)
    const transferred = AnalyticGeometry.describeCurve(edge.curve)
    assert.ok(distance(BsplineCurve.evaluatePoint(transferred, (first + last) / 2), BsplineCurve.evaluatePoint(curve, 0)) < 1e-8)
})

test('the natural domain of an unclamped spline is preserved when two interior trims cross the seam', () => {
    const curve = {
        type: 'bspline_curve', degree: 2, controlPoints: [[-1, 0, 0], [1, 0, 0], [2, 3, 0], [0, 1, 0], [0, -1, 0]],
        knotVector: [0, 1, 2, 3, 4, 5, 6, 7], domain: [2, 5]
    }
    const range = [4.3, 2.8]
    /**
     * Evaluates the original basis before trimming.
     * @param {number} u Curve parameter.
     * @returns {number[]} Evaluated position.
     */
    const point = (u) => BsplineCurve.evaluatePoint(curve, u)
    const transfer = resolveClosedBsplineSeam(curve, range, range.map(point), 1e-7, point(2), point(5))
    for (let i = 0; i <= 100; i++) {
        const u = 4.3 + (1.5 * i) / 100
        assert.ok(distance(BsplineCurve.evaluatePoint(transfer.curve, u), point(u > 5 ? u - 3 : u)) < 1e-10)
    }
})

test('the public planar face and free wire follow the same two source arcs', async () => {
    const { bytes, source, curve, points } = createClosedBsplineTrimFixture(0, true)
    const polyline = Array.from({ length: 1001 }, (_, i) => {
        const u = 0.8 + (0.5 * i) / 1000
        return BsplineCurve.evaluatePoint(curve, u > 1 ? u - 1 : u)
    })
    const area = Math.abs(polyline.reduce((sum, p, i) => {
        const q = polyline[(i + 1) % polyline.length]
        return sum + (p[0] * q[1] - p[1] * q[0]) / 2
    }, 0))
    const options = { linearDeflectionType: 'absolute_value', linearDeflection: 0.002, angularDeflection: 0.1 }
    const result = await ReadStepFile(bytes, options)
    assert.equal(result.success, true)
    const { attributes, index } = result.meshes[0]
    let meshArea = 0
    for (let i = 0; i < index.array.length; i += 3) {
        const [a, b, c] = index.array.slice(i, i + 3).map((id) => attributes.position.array.slice(3 * id, 3 * id + 3))
        meshArea += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2
    }
    assert.ok(Math.abs(meshArea - area) < 0.005, `${meshArea} vs ${area}`)
    const doc = StepEntityLinker.link(parseStep(source))
    for (const forward of [true, false]) {
        const [line] = StandaloneCurveSampling.sampleEdge(doc.entities.get(17), forward, options)
        assert.deepEqual([line[0], line.at(-1)], forward ? points : points.toReversed())
        assert.ok(line.length > 3)
        for (const p of line) {
            assert.ok(polyline.some((sample) => distance(p, sample) < 0.006))
        }
        assert.ok(line.some((p) => distance(p, [0, 0, 0]) < 0.01))
    }
})

test('weighted reversed trims recover both vertex parameters at multiple uncertainties', () => {
    for (const gap of [0, 0.00002]) {
        for (const parameters of [[0.59, 0.08], [0.94, 0.35]]) {
            const { source, points } = createClosedBsplineTrimFixture(gap, false, { parameters, weights: [1, 0.5, 2, 1] })
            const edge = faceEdge(source)
            assert.ok(edge.transferredVertexTolerances.every((value) => value < 1e-10))
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            const [first, last] = edge.transferredParameterRange
            assert.ok(Math.abs(first - parameters[0]) < 1e-10)
            assert.ok(Math.abs(last - parameters[1] - 1) < 1e-10)
            assert.ok(distance(BsplineCurve.evaluatePoint(curve, first), points[1]) < 1e-10)
            assert.ok(distance(BsplineCurve.evaluatePoint(curve, last), points[0]) < 1e-10)
        }
    }
})
