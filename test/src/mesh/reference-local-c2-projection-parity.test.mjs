import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { solveScalarFunctionRoot } from '../../../src/brep/numeric/scalar-function-root.mjs'

test('local spline projection stops when a neighboring C2 interval cursor is exhausted', () => {
    // This deterministic set is compared with local curve distance search in the reference
    // diagnostic. Its last case has no reference local root: continuing farther on
    // the other side of the seed would incorrectly return a stationary point.
    let state = 0x71946328
    /** Advances a deterministic input generator. */
    const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296)
    let last
    for (let index = 0; index < 50; index += 1) {
        const degree = 1 + (index % 5)
        const multiplicity = 1 + (index % degree)
        const knots = [0, 0.1, 0.37, 0.74, 1]
        const multiplicities = [degree + 1, multiplicity, multiplicity, multiplicity, degree + 1]
        const knotVector = knots.flatMap((knot, knotIndex) => Array(multiplicities[knotIndex]).fill(knot))
        const count = knotVector.length - degree - 1
        const scale = 10 ** (Math.floor(random() * 7) - 3)
        const controlPoints = Array.from({ length: count }, () => [
            (random() * 2 - 1) * scale,
            (random() * 2 - 1) * scale,
            (random() * 2 - 1) * scale
        ])
        const weights = index % 2 ? Array.from({ length: count }, () => 0.1 + random() * 2) : null
        const domain = index % 3 ? [0.07, 0.93] : [0, 1]
        const seed = domain[0] + random() * (domain[1] - domain[0])
        const curve = {
            type: 'bspline_curve', degree, knots, multiplicities, knotVector, domain, controlPoints, ...(weights ? { weights } : {})
        }
        const onCurve = BsplineCurve.evaluateAdaptorPoint(curve, seed, domain)
        const displacement = [0, 1e-12, 1e-8, 0.01 * scale, scale][index % 5]
        const point = onCurve.map((coordinate, axis) => coordinate + displacement * (axis === 2 ? -0.3 : axis === 1 ? -0.7 : 0.4))
        const precision = [1e-10, 1e-7, 1e-5][index % 3]
        last = { curve, point, seed, domain, precision }
    }
    assert.equal(BsplineCurveProjection.solveGeometricCurveLocalRoot(last.curve, last.point, last.seed, last.domain, last.precision, last.domain), null)
})

/** Creates deterministic curves and queries spanning multiple C2 intervals. */
function makeNarrowProjectionCase(caseIndex) {
    let state = 0xac137de1
    /** Advances a deterministic input generator. */
    const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296)
    let last
    for (let index = 0; index <= caseIndex; index += 1) {
        const degree = 1 + Math.floor(random() * 5)
        const multiplicity = 1 + Math.floor(random() * degree)
        const knots = [0, 0.1, 0.37, 0.74, 1]
        const multiplicities = [degree + 1, multiplicity, multiplicity, multiplicity, degree + 1]
        const knotVector = knots.flatMap((knot, knotIndex) => Array(multiplicities[knotIndex]).fill(knot))
        const count = knotVector.length - degree - 1
        const scale = 10 ** (Math.floor(random() * 7) - 3)
        const controlPoints = Array.from({ length: count }, () => [
            (random() * 2 - 1) * scale,
            (random() * 2 - 1) * scale,
            (random() * 2 - 1) * scale
        ])
        const weights = random() < 0.5 ? Array.from({ length: count }, () => 0.1 + random() * 2) : null
        const domain = random() < 0.5 ? [0, 1] : [0.03, 0.97]
        const first = domain[0] + random() * (domain[1] - domain[0]) * 0.45
        const lastParameter = first + (0.1 + random() * 0.8) * (domain[1] - first)
        const bounds = [first, lastParameter]
        const seed = [first, lastParameter, first + random() * (lastParameter - first)][Math.floor(random() * 3)]
        const curve = {
            type: 'bspline_curve', degree, knots, multiplicities, knotVector, domain, controlPoints, ...(weights ? { weights } : {})
        }
        const onCurve = BsplineCurve.evaluateAdaptorPoint(curve, seed, domain)
        const offset = [0, 1e-8, 0.01 * scale, scale][Math.floor(random() * 4)]
        const point = onCurve.map((value, axis) => value + offset * [0.4, -0.7, -0.3][axis])
        const precision = [1e-10, 1e-7, 1e-5][Math.floor(random() * 3)]
        last = { curve, point, seed, bounds, precision, domain }
    }
    return last
}

test('local projection keeps adaptor intervals distinct from a narrowed search range', () => {
    const sample = makeNarrowProjectionCase(4)
    // Local curve distance search reports failure for this generated seed and range.
    assert.equal(
        BsplineCurveProjection.solveGeometricCurveLocalRoot(sample.curve, sample.point, sample.seed, sample.bounds, sample.precision, sample.domain),
        null
    )
})

test('local projection retains reference seed behavior when clipped interval bounds reverse', () => {
    const sample = makeNarrowProjectionCase(9)
    const result = BsplineCurveProjection.solveGeometricCurveLocalRoot(
        sample.curve, sample.point, sample.seed, sample.bounds, sample.precision, sample.domain
    )
    // The reference local solve returns this on-curve point at the search endpoint.
    assert.equal(result?.parameter, sample.seed)
    assert.deepStrictEqual(result?.point, sample.point)
})

test('scalar root applies reference initial bound checks in order', () => {
    const visited = []
    const fn = {
        /** Captures a scalar value evaluation. */
        value(parameter) {
            visited.push(parameter)
            return 0
        },
        /** Captures the scalar value and derivative evaluation. */
        values(parameter) {
            visited.push(parameter)
            return { value: 0, derivative: 1 }
        }
    }
    assert.equal(solveScalarFunctionRoot(fn, 0, [2, 1]), 2)
    assert.equal(visited[0], 2)
})
