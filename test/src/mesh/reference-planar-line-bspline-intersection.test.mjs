import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { intersectPlanarLineBspline } from '../../../src/brep/planar/healing/line-bspline-intersections.mjs'

/** Builds a monotone spline in a line-aligned frame, with a C1 break for degree one. */
function buildCurve(degree, direction, variant) {
    const knots = [0, 0.5, 1]
    const multiplicities = [degree + 1, 1, degree + 1]
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const normal = [direction[1], -direction[0]]
    const base = [0.1 * variant, -0.2 * variant]
    const count = degree + 2
    const controlPoints = Array.from({ length: count }, (_, index) => {
        const u = index / (count - 1)
        const v = 0.1 * Math.sin(index * 0.83 + variant)
        return [base[0] + normal[0] * u + direction[0] * v, base[1] + normal[1] * u + direction[1] * v, 0]
    })
    return { type: 'bspline_curve', degree, controlPoints, knots, multiplicities, knotVector, domain: [0, 1] }
}

/** Places a bounded line through a selected point of the spline. */
function lineThrough(curve, parameter, direction, lineParameter) {
    const point = BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain)
    return { origin: [point[0] - direction[0] * lineParameter, point[1] - direction[1] * lineParameter], direction }
}

test('composite spline intersection uses the reference full-adaptor endpoint transition', () => {
    const curve = buildCurve(1, [0, 1], 0)
    const line = lineThrough(curve, 0.13, [0, 1], 0.2)
    assert.deepStrictEqual(intersectPlanarLineBspline(line, [0, 0.4], curve, [0.13, 0.87]), [[0.2, 0.13, 1, 1]])
})

test('spline root at a trimmed endpoint retains reference sampled-zero arithmetic', () => {
    const curve = buildCurve(3, [1, 0], 2)
    const line = lineThrough(curve, 0.87, [1, 0], 0.2)
    assert.deepStrictEqual(intersectPlanarLineBspline(line, [0, 0.4], curve, [0.13, 0.87]), [[0.2, 0.8699999999999999, 1, 2]])
})

test('periodic, rational and overlapping spline intersections use the general path', () => {
    const curve = buildCurve(3, [0, 1], 0)
    const line = { origin: [0, 0], direction: [0, 1] }
    assert.equal(intersectPlanarLineBspline(line, [0, 1], { ...curve, weights: [1, 1, 1, 1, 1] }, [0, 1]), null)
    const periodicKnots = [0, 1, 2, 3]
    const periodicMultiplicities = [1, 1, 1, 1]
    const periodic = {
        type: 'bspline_curve',
        degree: 3,
        periodic: true,
        knots: periodicKnots,
        multiplicities: periodicMultiplicities,
        knotVector: PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(periodicKnots, periodicMultiplicities, 3),
        domain: [0, 3],
        controlPoints: [[0, 0, 0], [0.5, 0.2, 0], [1, 0.8, 0]]
    }
    assert.equal(intersectPlanarLineBspline(line, [0, 1], periodic, [0, 3]), null)
    const overlapping = { ...curve, controlPoints: curve.controlPoints.map((point) => [0, point[1], 0]) }
    assert.equal(intersectPlanarLineBspline(line, [0, 1], overlapping, [0, 1]), null)
})


test('repeated-knot endpoint retains reference adaptor cache and point ordering', () => {
    const degree = 1
    const knots = [0, 0.1, 0.37, 0.74, 1]
    const multiplicities = [2, 1, 1, 1, 2]
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const controlPoints = Array.from({ length: 5 }, (_, index) => [index / 4, 0.1 * Math.sin(index * 0.8), 0])
    const curve = { type: 'bspline_curve', degree, knots, multiplicities, knotVector, controlPoints, domain: [0, 1] }
    const line = { origin: [0.5, 0.09995736030415052], direction: [0, 1] }
    assert.deepStrictEqual(intersectPlanarLineBspline(line, [0, 1], curve, [0, 1]), [
        [-1.3877787807814457e-17, 0.36999999999999994, 0, 1]
    ])
})
