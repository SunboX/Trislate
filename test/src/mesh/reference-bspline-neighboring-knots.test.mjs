import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

test('adjacent-span walks retain reference adaptor values across repeated knots and periodic seams', async () => {
    const reference = await referenceReady
    const cases = []
    for (const periodic of [false, true]) {
        for (const rational of [false, true]) {
            const degree = 2
            const knots = [-0.75, -0.5, -0.125, 0, 0.03125, 0.5, 0.875, 1.5]
            const limit = periodic ? 1 : degree + 1
            const multiplicities = [limit, 1, 2, 1, 1, 2, 1, limit]
            const knotVector = periodic
                ? PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree)
                : knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
            const count = periodic
                ? multiplicities.slice(1).reduce((total, multiplicity) => total + multiplicity, 0)
                : knotVector.length - degree - 1
            const controlPoints = Array.from({ length: count }, (_, i) => [i % 4, (i * i) % 7, (i % 3) - 1])
            const domain = [knots[0], knots.at(-1)]
            const curve = { type: 'bspline_curve', degree, periodic, knots, multiplicities, knotVector, controlPoints, domain }
            if (rational) curve.weights = controlPoints.map((_, i) => 1 + (i % 4) * 0.125)
            const forward = [domain[0] - 0.125, domain[0]]
            for (let i = 1; i < knots.length; i += 1) {
                const knot = knots[i]
                const spacing = BsplineKnotInsertion.knotComparisonEpsilon(knot)
                forward.push((knots[i - 1] + knot) / 2, knot - spacing, knot, knot + spacing)
            }
            forward.push(domain[1] + 0.25)
            const parameters = [...forward, ...forward.toReversed()]
            const result = reference.TraceBSplineCurveProjection({ curve, point: [0.7, 0.4, 0.1], parameters })
            assert.equal(result.success, true)
            cases.push({ curve, samples: result.evaluations })
        }
    }

    // Interleave independent curves so an index from either direction can only be a hint.
    for (let i = 0; i < cases[0].samples.length; i += 1) {
        for (const { curve, samples } of cases) {
            const sample = samples[i]
            assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(curve, sample.parameter), sample.adaptorD0Point)
        }
    }
})

test('live neighboring intervals survive knot mutation and nested evaluation of a different curve', async () => {
    const reference = await referenceReady
    const knots = [-2, -1, -0.5, -0.125, 0.125, 0.5, 1, 2, 4]
    const live = [knots[0], ...knots, knots.at(-1)]
    const other = [-5, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 4]
    let reads = 0
    Object.defineProperty(live, 3, {
        get() {
            reads += 1
            BsplineSurfacePolynomial.locateCacheSpan(other, 1, reads % 2 ? 3.5 : -4.5)
            return knots[2]
        }
    })
    for (const middle of [0.125, 0.375, -0.0625]) {
        knots[4] = live[5] = middle
        // Reference first derivative in segment i has Y component i, including one-sided knot values.
        let y = 0
        const controlPoints = knots.map((x, i) => {
            if (i > 0) y += (x - knots[i - 1]) * (i - 1)
            return [x, y, -0]
        })
        const multiplicities = knots.map((_, i) => (i === 0 || i === knots.length - 1 ? 2 : 1))
        const curve = { degree: 1, knots, multiplicities, controlPoints, domain: [knots[0], knots.at(-1)] }
        const forward = knots.slice(1).flatMap((x, i) => [(x + knots[i]) / 2, x - BsplineKnotInsertion.knotComparisonEpsilon(x), x])
        const parameters = [...forward, ...forward.toReversed()]
        const result = reference.TraceBSplineCurveProjection({ curve, point: [0, 0, 0], parameters })
        assert.equal(result.success, true)
        for (const sample of result.evaluations) {
            assert.equal(BsplineSurfacePolynomial.locateCacheSpan(live, 1, sample.parameter), sample.adaptorD1Only[1] + 1)
        }
    }
    assert.ok(reads > 0)
})
